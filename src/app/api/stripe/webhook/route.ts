import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { cleanEnv, getOwnerEmail } from '@/lib/env';
import { sendEmail } from '@/lib/email';
import { money } from '@/lib/format';
import { prisma } from '@/lib/prisma';
import { getStripe } from '@/lib/stripe';
import { applyStripeBalancePayment, applyStripeCheckoutPayment } from '@/lib/payments';
import {
  logSubscriptionLifecycle,
  recordSubscriptionInvoiceFailed,
  recordSubscriptionInvoicePaid,
  syncSubscriptionToCustomer,
} from '@/lib/stripe-subscriptions';
import { SUBSCRIPTION_STATUS_LABELS } from '@/lib/subscriptions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Stripe webhook endpoint.
 *
 * Handled events — configure exactly these on the endpoint in the Stripe
 * dashboard (https://<domain>/api/stripe/webhook):
 *   • checkout.session.completed  — invoice payments, "pay all", and signups
 *   • customer.subscription.created / .updated / .deleted
 *   • invoice.paid / invoice.payment_failed
 *
 * Idempotency. Stripe retries deliveries, and one real-world change can
 * arrive as several events, so nothing here may be written twice:
 *   1. every finished event id is recorded in `stripe_events` and a repeat
 *      delivery returns early — the id is written only AFTER the work
 *      succeeds, so a failed run is still retried normally;
 *   2. each handler is independently idempotent as well (payment rows keyed
 *      by session id, timeline notes keyed by the Stripe object id), which
 *      covers the same change arriving as two *different* event ids.
 *
 * Any other validly signed event is acknowledged with 200 and logged, so
 * Stripe doesn't retry it forever.
 */
export async function POST(req: NextRequest) {
  const stripe = getStripe();
  const secret = cleanEnv(process.env.STRIPE_WEBHOOK_SECRET);
  if (!stripe || !secret) {
    console.error(
      '[stripe-webhook] Rejected delivery: STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not configured on the server.'
    );
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 501 });
  }

  const signature = req.headers.get('stripe-signature');
  if (!signature) {
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
  }

  // Verify the signature against the RAW body before trusting anything in it.
  let event: Stripe.Event;
  try {
    const payload = await req.text();
    event = stripe.webhooks.constructEvent(payload, signature, secret);
  } catch (e) {
    console.warn(
      `[stripe-webhook] Signature verification failed: ${e instanceof Error ? e.message : e}`
    );
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  // Already fully processed? Acknowledge without redoing the work.
  if (await alreadyProcessed(event.id)) {
    console.log(`[stripe-webhook] Duplicate delivery of ${event.type} (${event.id}); skipping.`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    await handleEvent(event);
  } catch (e) {
    // Real processing failure (e.g. database down) — non-2xx so Stripe retries.
    console.error(
      `[stripe-webhook] Failed processing ${event.type} (${event.id}): ${
        e instanceof Error ? e.message : e
      }`
    );
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 });
  }

  await markProcessed(event);
  return NextResponse.json({ received: true });
}

/** Webhooks are POST-only; browsers poking the URL get an explicit 405. */
export function GET() {
  return NextResponse.json(
    { error: 'Method Not Allowed' },
    { status: 405, headers: { Allow: 'POST' } }
  );
}

/**
 * Has this exact event id already been processed to completion?
 *
 * A failure to reach the table must never block the payment path, so an error
 * here is logged and treated as "not seen" — the per-handler idempotency
 * below is what actually protects the data.
 */
async function alreadyProcessed(eventId: string): Promise<boolean> {
  try {
    const seen = await prisma.stripeEvent.findUnique({
      where: { id: eventId },
      select: { id: true },
    });
    return Boolean(seen);
  } catch (e) {
    console.error(
      `[stripe-webhook] Could not read stripe_events (has migration 0007 been applied?): ${
        e instanceof Error ? e.message : e
      }`
    );
    return false;
  }
}

/** Record a finished event id. Never fails the delivery — the work is already done. */
async function markProcessed(event: Stripe.Event) {
  try {
    await prisma.stripeEvent.create({ data: { id: event.id, type: event.type } });
  } catch (e) {
    console.error(
      `[stripe-webhook] Could not record processed event ${event.id}: ${
        e instanceof Error ? e.message : e
      }`
    );
  }
}

async function handleEvent(event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.completed':
      await handleCheckoutCompleted(event, event.data.object);
      break;

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      await handleSubscriptionChange(event, event.data.object);
      break;

    case 'invoice.paid':
      await handleInvoicePaid(event, event.data.object);
      break;

    case 'invoice.payment_failed':
      await handleInvoiceFailed(event, event.data.object);
      break;

    default:
      // Signed and valid, but nothing for this app to do.
      console.log(`[stripe-webhook] Ignoring unhandled event ${event.type} (${event.id}).`);
  }
}

async function handleCheckoutCompleted(event: Stripe.Event, session: Stripe.Checkout.Session) {
  const meta = session.metadata ?? {};
  if (session.payment_status !== 'paid') {
    console.log(
      `[stripe-webhook] ${event.type} ${event.id}: session ${session.id} payment_status=${session.payment_status}; ignoring.`
    );
    return;
  }

  if (meta.kind === 'balance' && meta.invoices) {
    // "Pay All" session: metadata carries [[invoiceId, cents], …].
    const entries = parseBalanceEntries(meta.invoices);
    if (!entries) {
      console.warn(
        `[stripe-webhook] ${event.type} ${event.id}: session ${session.id} has malformed balance metadata; ignoring.`
      );
      return;
    }
    const result = await applyStripeBalancePayment({ sessionId: session.id, entries });
    console.log(
      `[stripe-webhook] ${event.type} ${event.id}: balance session → applied ${result.applied}, duplicates ${result.duplicates}.`
    );
    if (result.applied > 0 && meta.customerId) {
      await sendPaymentReceipt(meta.customerId, session.amount_total ?? 0);
    }
    return;
  }

  if (meta.kind === 'signup' && meta.customerId) {
    await applySignupCheckout({
      sessionId: session.id,
      customerId: meta.customerId,
      mode: session.mode,
      amountTotalCents: session.amount_total ?? 0,
      planKey: meta.planKey ?? null,
      stripeCustomerId: idOf(session.customer),
      stripeSubscriptionId: idOf(session.subscription),
    });
    console.log(
      `[stripe-webhook] ${event.type} ${event.id}: signup session for customer ${meta.customerId} recorded.`
    );
    await sendPaymentReceipt(meta.customerId, session.amount_total ?? 0);
    return;
  }

  const invoiceId = meta.invoiceId;
  if (!invoiceId) {
    // Not one of ours (or metadata was lost) — acknowledge, don't crash.
    console.warn(
      `[stripe-webhook] ${event.type} ${event.id}: session ${session.id} has no invoiceId metadata; ignoring.`
    );
    return;
  }
  const result = await applyStripeCheckoutPayment({
    sessionId: session.id,
    invoiceId,
    amountTotalCents: session.amount_total ?? 0,
  });
  console.log(`[stripe-webhook] ${event.type} ${event.id}: invoice ${invoiceId} → ${result}.`);
  if (result === 'applied') {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { customerId: true },
    });
    if (invoice) await sendPaymentReceipt(invoice.customerId, session.amount_total ?? 0);
  }
}

/**
 * Mirror a subscription's current state onto the CRM customer.
 *
 * `created`/`updated`/`deleted` all funnel here because the payload is the
 * same shape and Stripe's own state is authoritative — re-syncing on every
 * event is naturally idempotent. Only the human-readable timeline note is
 * gated so it isn't written twice.
 */
async function handleSubscriptionChange(event: Stripe.Event, subscription: Stripe.Subscription) {
  const customerId = await syncSubscriptionToCustomer(subscription);
  if (!customerId) {
    console.warn(
      `[stripe-webhook] ${event.type} ${event.id}: subscription ${subscription.id} matched no CRM customer; mirror not updated.`
    );
    return;
  }

  const statusLabel = SUBSCRIPTION_STATUS_LABELS[subscription.status] ?? subscription.status;
  if (event.type === 'customer.subscription.created') {
    await logSubscriptionLifecycle(
      customerId,
      subscription.id,
      `Stripe subscription started (${statusLabel}).`,
      'created'
    );
  } else if (event.type === 'customer.subscription.deleted') {
    await logSubscriptionLifecycle(
      customerId,
      subscription.id,
      'Stripe subscription canceled — stop scheduling deliveries for this plan.',
      'deleted'
    );
    await alertOwner(
      `Subscription canceled: ${await customerName(customerId)}`,
      `A Stripe subscription was canceled.\n\nSubscription: ${subscription.id}\n\nCheck the Subscriptions page and stop scheduling deliveries for this plan.`
    );
  } else if (subscription.status === 'past_due' || subscription.status === 'unpaid') {
    // Only worth a note when the plan has actually gone bad; routine
    // updates (price sync, period roll) would otherwise spam the timeline.
    await logSubscriptionLifecycle(
      customerId,
      subscription.id,
      `Stripe subscription is now ${statusLabel}.`,
      `status-${subscription.status}`
    );
  }

  console.log(
    `[stripe-webhook] ${event.type} ${event.id}: subscription ${subscription.id} → customer ${customerId} (${subscription.status}).`
  );
}

async function handleInvoicePaid(event: Stripe.Event, invoice: Stripe.Invoice) {
  const label = money((invoice.amount_paid ?? 0) / 100);
  const { outcome, customerId } = await recordSubscriptionInvoicePaid(invoice, label);
  console.log(
    `[stripe-webhook] ${event.type} ${event.id}: invoice ${invoice.id} → ${outcome}${
      customerId ? ` (customer ${customerId})` : ''
    }.`
  );
  // The signup's very first invoice is already receipted by the checkout
  // handler; only later renewals need one from here.
  if (outcome === 'recorded' && customerId && invoice.billing_reason !== 'subscription_create') {
    await sendPaymentReceipt(customerId, invoice.amount_paid ?? 0);
  }
}

async function handleInvoiceFailed(event: Stripe.Event, invoice: Stripe.Invoice) {
  const label = money((invoice.amount_due ?? 0) / 100);
  const { outcome, customer } = await recordSubscriptionInvoiceFailed(invoice, label);
  console.log(
    `[stripe-webhook] ${event.type} ${event.id}: invoice ${invoice.id} → ${outcome}${
      customer ? ` (customer ${customer.id})` : ''
    }.`
  );
  if (outcome !== 'recorded') return;

  // A failed renewal is money at risk and needs a human, so the owner is told
  // directly rather than having to notice a badge on the dashboard.
  await alertOwner(
    `Payment failed: ${customer?.name ?? 'subscriber'} (${label})`,
    `A subscription payment of ${label} failed${customer ? ` for ${customer.name}` : ''}.\n\n` +
      `Stripe will retry automatically per your dunning settings.\n` +
      `Invoice: ${invoice.id ?? 'unknown'}\n` +
      `${customer?.email ? `Email: ${customer.email}\n` : ''}` +
      `${customer?.phone ? `Phone: ${customer.phone}\n` : ''}` +
      `\nReview it on the Subscriptions page.`
  );
}

/** `"cus_123"` or `{ id: "cus_123" }` → `"cus_123"`. */
function idOf(value: string | { id?: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id ?? null;
}

async function customerName(customerId: string): Promise<string> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { name: true },
  });
  return customer?.name ?? 'subscriber';
}

/** Email the owner about something that needs attention. Never fails the webhook. */
async function alertOwner(subject: string, body: string) {
  try {
    const to = getOwnerEmail();
    if (!to) return;
    await sendEmail({ to, subject, body, type: 'OTHER' });
  } catch (e) {
    console.error(
      `[stripe-webhook] Owner alert failed: ${e instanceof Error ? e.message : e}`
    );
  }
}

/**
 * Record a completed signup checkout. Idempotent via the session id: a
 * redelivered webhook is a no-op. One-time signups get a Payment row (their
 * order is invoiced/settled by the owner on delivery); subscription signups
 * get a comm-log entry plus the Stripe ids on their customer record —
 * recurring charges live in Stripe, not the invoice ledger.
 */
async function applySignupCheckout(input: {
  sessionId: string;
  customerId: string;
  mode: string;
  amountTotalCents: number;
  planKey: string | null;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
}) {
  // Link the Stripe ids first, so the customer is findable from later
  // subscription/invoice events even if the note below was already written.
  if (input.stripeCustomerId || input.stripeSubscriptionId) {
    await prisma.customer
      .update({
        where: { id: input.customerId },
        data: {
          ...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId } : {}),
          ...(input.stripeSubscriptionId
            ? { stripeSubscriptionId: input.stripeSubscriptionId }
            : {}),
          ...(input.planKey ? { subscriptionPlanKey: input.planKey } : {}),
        },
      })
      .catch((e) =>
        console.error(
          `[stripe-webhook] Could not link Stripe ids to customer ${input.customerId}: ${
            e instanceof Error ? e.message : e
          }`
        )
      );
  }

  const duplicate = await prisma.payment.findFirst({
    where: { method: 'STRIPE', reference: input.sessionId },
    select: { id: true },
  });
  const alreadyLogged =
    duplicate ??
    (await prisma.commLog.findFirst({
      where: { note: { contains: input.sessionId } },
      select: { id: true },
    }));
  if (alreadyLogged) return;

  if (input.mode === 'payment') {
    await prisma.payment.create({
      data: {
        customerId: input.customerId,
        method: 'STRIPE',
        amount: Math.round(input.amountTotalCents) / 100,
        reference: input.sessionId,
        note: 'One-time delivery paid at signup (Stripe Checkout)',
      },
    });
  } else {
    await prisma.commLog.create({
      data: {
        customerId: input.customerId,
        channel: 'NOTE',
        note: `Stripe subscription started${input.planKey ? ` (${input.planKey} plan)` : ''} — first payment ${money(
          input.amountTotalCents / 100
        )} received. Session ${input.sessionId}`,
      },
    });
  }
}

/** Parse "Pay All" metadata: a JSON array of [invoiceId, cents] pairs. */
function parseBalanceEntries(raw: string): { invoiceId: string; amountCents: number }[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const entries = parsed.map((pair) => {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'number') {
        throw new Error('bad entry');
      }
      return { invoiceId: pair[0], amountCents: Math.round(pair[1]) };
    });
    return entries.every((e) => e.amountCents > 0) ? entries : null;
  } catch {
    return null;
  }
}

/** Emailed receipt after a successful online payment. Failures only log — never fail the webhook. */
async function sendPaymentReceipt(customerId: string, amountCents: number) {
  try {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer?.email) return;
    await sendEmail({
      to: customer.email,
      subject: `Payment received — thank you! (${money(amountCents / 100)})`,
      body: `Hi ${customer.name.split(' ')[0]},

We received your online payment of ${money(amountCents / 100)}. Your balance is updated — you can see it any time in your portal.

Thanks for being a Garden State Water customer! 💧`,
      type: 'OTHER',
      customerId,
    });
  } catch (e) {
    console.error(
      `[stripe-webhook] Receipt email failed for customer ${customerId}: ${e instanceof Error ? e.message : e}`
    );
  }
}
