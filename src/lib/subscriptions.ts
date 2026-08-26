import type Stripe from 'stripe';

/**
 * Subscription maths and status vocabulary.
 *
 * The functions here are pure so they can be unit-tested without Stripe:
 * everything that talks to the network lives in `stripe-subscriptions.ts`.
 * Stripe is always the source of truth for a subscription — the columns on
 * `Customer` are a mirror the webhook keeps up to date so the admin can list
 * subscriptions without an API round-trip per row.
 */

/** Statuses that count toward monthly recurring revenue. */
export const MRR_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing']);

/** Statuses that mean money is owed but the plan hasn't ended yet. */
export const AT_RISK_STATUSES: ReadonlySet<string> = new Set([
  'past_due',
  'unpaid',
  'incomplete',
]);

export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Past due',
  unpaid: 'Unpaid',
  paused: 'Paused',
  canceled: 'Canceled',
  incomplete: 'Incomplete',
  incomplete_expired: 'Expired',
};

export const SUBSCRIPTION_STATUS_TONE: Record<string, string> = {
  active: 'green',
  trialing: 'blue',
  past_due: 'red',
  unpaid: 'red',
  paused: 'amber',
  canceled: 'slate',
  incomplete: 'amber',
  incomplete_expired: 'slate',
};

/** Unix seconds → Date, tolerating null/0/undefined. */
export function fromUnix(seconds: number | null | undefined): Date | null {
  if (!seconds || !Number.isFinite(seconds)) return null;
  return new Date(seconds * 1000);
}

/**
 * A recurring price normalized to cents per month.
 *
 * Annual plans are divided by 12 so a $429/yr plan and a $39/mo plan are
 * comparable in one MRR figure; weekly/daily intervals are scaled up the same
 * way. `interval_count` is honored ("every 3 months" is a third of its price
 * per month). Non-recurring line items contribute nothing.
 */
export function priceMonthlyCents(price: {
  unit_amount?: number | null;
  recurring?: { interval?: string | null; interval_count?: number | null } | null;
}, quantity = 1): number {
  const recurring = price.recurring;
  if (!recurring) return 0;
  const gross = (price.unit_amount ?? 0) * (quantity || 1);
  const count = recurring.interval_count && recurring.interval_count > 0 ? recurring.interval_count : 1;
  switch (recurring.interval) {
    case 'year':
      return (gross / 12) / count;
    case 'month':
      return gross / count;
    case 'week':
      return (gross * 52) / 12 / count;
    case 'day':
      return (gross * 365) / 12 / count;
    default:
      return 0;
  }
}

/** A whole subscription's contribution to MRR, in cents. */
export function subscriptionMonthlyCents(sub: Stripe.Subscription): number {
  let total = 0;
  for (const item of sub.items?.data ?? []) {
    total += priceMonthlyCents(item.price, item.quantity ?? 1);
  }
  return Math.round(total);
}

/**
 * The subscription's headline recurring charge (what the customer is billed
 * each period, not normalized) in cents, plus its interval.
 */
export function subscriptionChargeCents(sub: Stripe.Subscription): number {
  let total = 0;
  for (const item of sub.items?.data ?? []) {
    total += (item.price?.unit_amount ?? 0) * (item.quantity ?? 1);
  }
  return Math.round(total);
}

export function subscriptionInterval(sub: Stripe.Subscription): string | null {
  return sub.items?.data?.[0]?.price?.recurring?.interval ?? null;
}

/**
 * When the current period ends — i.e. the next renewal date.
 *
 * Stripe moved this field from the subscription onto its items in a later API
 * version than the one this SDK pins, so both locations are checked and the
 * earliest real value wins. Reading defensively means an API-version bump
 * can't silently blank out every "next billing" date in the admin.
 */
export function subscriptionPeriodEnd(sub: Stripe.Subscription): Date | null {
  const loose = sub as unknown as { current_period_end?: number | null };
  const candidates: (number | null | undefined)[] = [loose.current_period_end];
  for (const item of sub.items?.data ?? []) {
    candidates.push((item as unknown as { current_period_end?: number | null }).current_period_end);
  }
  const times = candidates
    .map((c) => (c && Number.isFinite(c) ? c : null))
    .filter((c): c is number => c !== null);
  if (times.length === 0) return null;
  return fromUnix(Math.min(...times));
}

/** The Stripe customer id, whether the field is expanded or just an id string. */
export function stripeCustomerIdOf(sub: Stripe.Subscription): string | null {
  const customer = sub.customer as string | { id?: string } | null;
  if (!customer) return null;
  return typeof customer === 'string' ? customer : customer.id ?? null;
}

/** The email on the expanded Stripe customer, when it was expanded. */
export function stripeCustomerEmailOf(sub: Stripe.Subscription): string | null {
  const customer = sub.customer as { email?: string | null; deleted?: boolean } | string | null;
  if (!customer || typeof customer === 'string') return null;
  return customer.email ?? null;
}

export interface SubscriptionTotals {
  /** Monthly recurring revenue in cents, active + trialing only. */
  mrrCents: number;
  active: number;
  trialing: number;
  pastDue: number;
  paused: number;
  canceled: number;
  total: number;
}

/** Roll a list of subscription statuses + monthly amounts into the overview tiles. */
export function totalsFor(
  rows: { status: string; monthlyCents: number }[]
): SubscriptionTotals {
  const totals: SubscriptionTotals = {
    mrrCents: 0,
    active: 0,
    trialing: 0,
    pastDue: 0,
    paused: 0,
    canceled: 0,
    total: rows.length,
  };
  for (const row of rows) {
    if (MRR_STATUSES.has(row.status)) totals.mrrCents += row.monthlyCents;
    if (row.status === 'active') totals.active++;
    else if (row.status === 'trialing') totals.trialing++;
    else if (row.status === 'paused') totals.paused++;
    else if (AT_RISK_STATUSES.has(row.status)) totals.pastDue++;
    else if (row.status === 'canceled' || row.status === 'incomplete_expired') totals.canceled++;
  }
  totals.mrrCents = Math.round(totals.mrrCents);
  return totals;
}
