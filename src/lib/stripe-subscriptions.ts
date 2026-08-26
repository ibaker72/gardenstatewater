import type Stripe from 'stripe';
import type { Customer, Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { getStripe } from './stripe';
import {
  fromUnix,
  stripeCustomerEmailOf,
  stripeCustomerIdOf,
  subscriptionChargeCents,
  subscriptionInterval,
  subscriptionMonthlyCents,
  subscriptionPeriodEnd,
  totalsFor,
  type SubscriptionTotals,
} from './subscriptions';

// Server-only: reads STRIPE_SECRET_KEY (via getStripe) and the database.

export interface SubscriptionRow {
  subscriptionId: string;
  stripeCustomerId: string | null;
  status: string;
  planKey: string | null;
  planName: string;
  /** What they're billed each period, in cents. */
  chargeCents: number;
  /** Normalized to a month, for MRR. */
  monthlyCents: number;
  interval: string | null;
  currentPeriodEnd: Date | null;
  startedAt: Date | null;
  canceledAt: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The matched CRM customer, when we could find one. */
  customer: Pick<
    Customer,
    'id' | 'name' | 'email' | 'phone' | 'address' | 'city' | 'state' | 'zip' | 'status' | 'plan' | 'planJugs' | 'deliveryNotes'
  > | null;
  /** Email from Stripe, used when no CRM customer matched. */
  stripeEmail: string | null;
}

export type SubscriptionsResult =
  | {
      status: 'ok';
      rows: SubscriptionRow[];
      totals: SubscriptionTotals;
      /**
       * True when the CRM lookup failed — almost always because migration
       * 0007 hasn't been applied yet, so the mirror columns don't exist.
       * Stripe figures are still accurate; the customer join is not.
       */
      degraded: boolean;
    }
  /** No STRIPE_SECRET_KEY on this deployment. */
  | { status: 'unconfigured' }
  /** Stripe answered with an error (bad key, network, rate limit…). */
  | { status: 'error'; message: string };

/** The plan's display name from the Stripe price/product, falling back to the plan key. */
function planNameOf(sub: Stripe.Subscription): string {
  const price = sub.items?.data?.[0]?.price;
  const product = price?.product as { name?: string } | string | null | undefined;
  if (product && typeof product !== 'string' && product.name) return product.name;
  if (price?.nickname) return price.nickname;
  return sub.metadata?.planKey ?? 'Subscription';
}

/**
 * Find the CRM customer behind a Stripe subscription.
 *
 * Checkout stamps `customerId` into `subscription_data.metadata`, so that is
 * the reliable link and is tried first. The id columns come next (set by an
 * earlier sync), and email is the last resort — it's the only thing available
 * for a subscription created before the mirror columns existed.
 */
/**
 * Set once when a CRM lookup fails against a database that predates the
 * mirror columns, so the page can say so instead of showing every
 * subscription as unmatched.
 */
let mirrorUnavailable = false;

async function matchCustomer(sub: Stripe.Subscription): Promise<Customer | null> {
  try {
    return await matchCustomerUnsafe(sub);
  } catch (e) {
    // The mirror columns are queried here, so a database that hasn't had
    // migration 0007 applied throws. Degrade to "unmatched" rather than
    // taking down the page or 500-ing a webhook Stripe would then retry.
    mirrorUnavailable = true;
    console.error(
      `[subscriptions] CRM lookup failed for ${sub.id} (has migration 0007 been applied?): ${
        e instanceof Error ? e.message : e
      }`
    );
    return null;
  }
}

async function matchCustomerUnsafe(sub: Stripe.Subscription): Promise<Customer | null> {
  const metaId = sub.metadata?.customerId;
  if (metaId) {
    const byMeta = await prisma.customer.findUnique({ where: { id: metaId } });
    if (byMeta) return byMeta;
  }

  const bySubscription = await prisma.customer.findFirst({
    where: { stripeSubscriptionId: sub.id },
  });
  if (bySubscription) return bySubscription;

  const stripeCustomerId = stripeCustomerIdOf(sub);
  if (stripeCustomerId) {
    const byCustomerId = await prisma.customer.findFirst({ where: { stripeCustomerId } });
    if (byCustomerId) return byCustomerId;
  }

  const email = stripeCustomerEmailOf(sub);
  if (email) {
    const byEmail = await prisma.customer.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (byEmail) return byEmail;
  }

  return null;
}

/**
 * Write a Stripe subscription's current state onto the matched CRM customer.
 *
 * Only ever writes to our own database — it never calls back into Stripe to
 * change anything, so running it against the live account is read-only from
 * Stripe's point of view. Returns the customer id it updated, or null when no
 * CRM record could be matched.
 */
export async function syncSubscriptionToCustomer(sub: Stripe.Subscription): Promise<string | null> {
  const customer = await matchCustomer(sub);
  if (!customer) return null;

  const canceledAt = fromUnix(sub.canceled_at);
  try {
    await prisma.customer.update({
      where: { id: customer.id },
      data: {
        stripeCustomerId: stripeCustomerIdOf(sub) ?? customer.stripeCustomerId,
        stripeSubscriptionId: sub.id,
        subscriptionStatus: sub.status,
        subscriptionPlanKey: sub.metadata?.planKey ?? customer.subscriptionPlanKey,
        subscriptionAmount: subscriptionChargeCents(sub) / 100,
        subscriptionInterval: subscriptionInterval(sub),
        currentPeriodEnd: subscriptionPeriodEnd(sub),
        subscriptionStartedAt: fromUnix(sub.start_date) ?? customer.subscriptionStartedAt,
        subscriptionCanceledAt: canceledAt,
      },
    });
  } catch (e) {
    mirrorUnavailable = true;
    console.error(
      `[subscriptions] Could not write the mirror for ${sub.id} (has migration 0007 been applied?): ${
        e instanceof Error ? e.message : e
      }`
    );
    return null;
  }
  return customer.id;
}

/**
 * Every subscription in the Stripe account, newest first, joined to the CRM.
 *
 * Read-only: it lists from Stripe and reads the database, and writes nothing.
 * Stripe is queried directly (rather than served from the mirror columns) so
 * the page is correct even for subscriptions that predate the mirror or whose
 * webhook delivery failed.
 */
export async function listSubscriptions(limit = 200): Promise<SubscriptionsResult> {
  const stripe = getStripe();
  if (!stripe) return { status: 'unconfigured' };

  // Re-evaluated on every load, so applying the migration clears the warning
  // on the next refresh instead of waiting for the process to recycle.
  mirrorUnavailable = false;

  let subs: Stripe.Subscription[];
  try {
    subs = await stripe.subscriptions
      .list({ status: 'all', limit: 100, expand: ['data.customer', 'data.items.data.price.product'] })
      .autoPagingToArray({ limit });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[subscriptions] Stripe list failed: ${message}`);
    return { status: 'error', message };
  }

  const rows: SubscriptionRow[] = [];
  for (const sub of subs) {
    const customer = await matchCustomer(sub);
    rows.push({
      subscriptionId: sub.id,
      stripeCustomerId: stripeCustomerIdOf(sub),
      status: sub.status,
      planKey: sub.metadata?.planKey ?? null,
      planName: planNameOf(sub),
      chargeCents: subscriptionChargeCents(sub),
      monthlyCents: subscriptionMonthlyCents(sub),
      interval: subscriptionInterval(sub),
      currentPeriodEnd: subscriptionPeriodEnd(sub),
      startedAt: fromUnix(sub.start_date),
      canceledAt: fromUnix(sub.canceled_at),
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      customer: customer
        ? {
            id: customer.id,
            name: customer.name,
            email: customer.email,
            phone: customer.phone,
            address: customer.address,
            city: customer.city,
            state: customer.state,
            zip: customer.zip,
            status: customer.status,
            plan: customer.plan,
            planJugs: customer.planJugs,
            deliveryNotes: customer.deliveryNotes,
          }
        : null,
      stripeEmail: stripeCustomerEmailOf(sub),
    });
  }

  rows.sort((a, b) => (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0));
  return { status: 'ok', rows, totals: totalsFor(rows), degraded: mirrorUnavailable };
}

// ── Subscription invoices ───────────────────────────────────────────────────
//
// Renewal payments are deliberately NOT written to the `Payment` ledger.
// `customerBalances()` computes a balance as (delivered order totals − ALL
// payments), and subscription orders are created with a $0 total because the
// plan is billed by Stripe, not by an app invoice. A $39 renewal Payment row
// would therefore drag that customer's balance to −$39 and make every
// subscriber look like they're owed a refund. Renewals are recorded on the
// customer timeline and in the mirror columns instead, which is what the
// admin reads.

/** The subscription id on an invoice, across both Stripe API field layouts. */
function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const loose = invoice as unknown as {
    subscription?: string | { id?: string } | null;
    parent?: { subscription_details?: { subscription?: string | { id?: string } | null } | null } | null;
  };
  const candidates = [loose.subscription, loose.parent?.subscription_details?.subscription];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const id = typeof candidate === 'string' ? candidate : candidate.id;
    if (id) return id;
  }
  return null;
}

function invoiceCustomerId(invoice: Stripe.Invoice): string | null {
  const customer = invoice.customer as string | { id?: string } | null | undefined;
  if (!customer) return null;
  return typeof customer === 'string' ? customer : customer.id ?? null;
}

/** Resolve the CRM customer behind a Stripe invoice: subscription → customer → email. */
async function customerForInvoice(invoice: Stripe.Invoice): Promise<Customer | null> {
  try {
    return await customerForInvoiceUnsafe(invoice);
  } catch (e) {
    // Same story as matchCustomer: the mirror columns may not exist yet.
    mirrorUnavailable = true;
    console.error(
      `[subscriptions] Invoice lookup failed for ${invoice.id} (has migration 0007 been applied?): ${
        e instanceof Error ? e.message : e
      }`
    );
    return null;
  }
}

async function customerForInvoiceUnsafe(invoice: Stripe.Invoice): Promise<Customer | null> {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (subscriptionId) {
    const bySub = await prisma.customer.findFirst({
      where: { stripeSubscriptionId: subscriptionId },
    });
    if (bySub) return bySub;
  }

  const stripeCustomerId = invoiceCustomerId(invoice);
  if (stripeCustomerId) {
    const byCustomer = await prisma.customer.findFirst({ where: { stripeCustomerId } });
    if (byCustomer) return byCustomer;
  }

  const email = invoice.customer_email;
  if (email) {
    const byEmail = await prisma.customer.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (byEmail) return byEmail;
  }

  return null;
}

/**
 * Has this Stripe object id already been written to the customer's timeline?
 * Belt-and-braces alongside the event-id table: the same real-world payment
 * can reach us as more than one event type.
 */
async function alreadyLogged(stripeId: string): Promise<boolean> {
  const existing = await prisma.commLog.findFirst({
    where: { note: { contains: stripeId } },
    select: { id: true },
  });
  return Boolean(existing);
}

/**
 * Write mirror columns, tolerating a database that predates them.
 *
 * The timeline note is the record that matters operationally; these columns
 * are a convenience for other screens, so failing to write them must never
 * cost us a 200 on the webhook and send Stripe into a retry loop.
 */
async function stampMirror(customerId: string, data: Prisma.CustomerUpdateInput) {
  try {
    await prisma.customer.update({ where: { id: customerId }, data });
  } catch (e) {
    mirrorUnavailable = true;
    console.error(
      `[subscriptions] Could not stamp the mirror for customer ${customerId} (has migration 0007 been applied?): ${
        e instanceof Error ? e.message : e
      }`
    );
  }
}

export type InvoiceOutcome = 'recorded' | 'duplicate' | 'unmatched';

/** A paid subscription invoice: stamp the mirror and note it on the timeline. */
export async function recordSubscriptionInvoicePaid(
  invoice: Stripe.Invoice,
  amountLabel: string
): Promise<{ outcome: InvoiceOutcome; customerId: string | null }> {
  const customer = await customerForInvoice(invoice);
  if (!customer) return { outcome: 'unmatched', customerId: null };
  if (invoice.id && (await alreadyLogged(invoice.id))) {
    return { outcome: 'duplicate', customerId: customer.id };
  }

  const paidAt = fromUnix(invoice.status_transitions?.paid_at) ?? new Date();
  await stampMirror(customer.id, { lastPaymentAt: paidAt, lastPaymentFailedAt: null });
  await prisma.commLog.create({
    data: {
      customerId: customer.id,
      channel: 'NOTE',
      note: `Subscription payment received — ${amountLabel}. Stripe invoice ${invoice.id ?? 'unknown'}`,
    },
  });
  return { outcome: 'recorded', customerId: customer.id };
}

/** A failed subscription invoice: stamp the mirror and note it on the timeline. */
export async function recordSubscriptionInvoiceFailed(
  invoice: Stripe.Invoice,
  amountLabel: string
): Promise<{ outcome: InvoiceOutcome; customer: Customer | null }> {
  const customer = await customerForInvoice(invoice);
  if (!customer) return { outcome: 'unmatched', customer: null };
  const marker = `${invoice.id ?? 'unknown'}:failed`;
  if (await alreadyLogged(marker)) return { outcome: 'duplicate', customer };

  await stampMirror(customer.id, { lastPaymentFailedAt: new Date() });
  await prisma.commLog.create({
    data: {
      customerId: customer.id,
      channel: 'NOTE',
      note: `⚠ Subscription payment FAILED — ${amountLabel}. Stripe will retry. Ref ${marker}`,
    },
  });
  return { outcome: 'recorded', customer };
}

/** Note a subscription lifecycle change on the customer's timeline (idempotent). */
export async function logSubscriptionLifecycle(
  customerId: string,
  subscriptionId: string,
  message: string,
  marker: string
): Promise<boolean> {
  const key = `${subscriptionId}:${marker}`;
  if (await alreadyLogged(key)) return false;
  await prisma.commLog.create({
    data: { customerId, channel: 'NOTE', note: `${message} Ref ${key}` },
  });
  return true;
}
