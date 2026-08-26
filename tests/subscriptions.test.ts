import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type Stripe from 'stripe';
import {
  fromUnix,
  priceMonthlyCents,
  subscriptionChargeCents,
  subscriptionMonthlyCents,
  subscriptionPeriodEnd,
  totalsFor,
} from '../src/lib/subscriptions';

/** Minimal Stripe-shaped subscription for the pure maths under test. */
function sub(
  items: { unit_amount: number; interval: string; interval_count?: number; quantity?: number }[],
  extra: Record<string, unknown> = {}
): Stripe.Subscription {
  return {
    items: {
      data: items.map((i) => ({
        price: {
          unit_amount: i.unit_amount,
          recurring: { interval: i.interval, interval_count: i.interval_count ?? 1 },
        },
        quantity: i.quantity ?? 1,
      })),
    },
    ...extra,
  } as unknown as Stripe.Subscription;
}

describe('priceMonthlyCents', () => {
  it('passes a monthly price straight through', () => {
    assert.equal(priceMonthlyCents({ unit_amount: 3900, recurring: { interval: 'month' } }), 3900);
  });

  it('spreads a yearly price over twelve months', () => {
    assert.equal(priceMonthlyCents({ unit_amount: 42900, recurring: { interval: 'year' } }), 3575);
  });

  it('honors interval_count', () => {
    // "$90 every 3 months" is $30/month.
    assert.equal(
      priceMonthlyCents({ unit_amount: 9000, recurring: { interval: 'month', interval_count: 3 } }),
      3000
    );
  });

  it('scales weekly and daily intervals up to a month', () => {
    assert.equal(
      Math.round(priceMonthlyCents({ unit_amount: 1000, recurring: { interval: 'week' } })),
      4333
    );
    assert.ok(priceMonthlyCents({ unit_amount: 100, recurring: { interval: 'day' } }) > 3000);
  });

  it('multiplies by quantity', () => {
    assert.equal(
      priceMonthlyCents({ unit_amount: 3900, recurring: { interval: 'month' } }, 3),
      11700
    );
  });

  it('ignores a one-off (non-recurring) price', () => {
    assert.equal(priceMonthlyCents({ unit_amount: 5000, recurring: null }), 0);
  });
});

describe('subscription totals', () => {
  it('reports the live Hydrate plan as $39/mo', () => {
    const hydrate = sub([{ unit_amount: 3900, interval: 'month' }]);
    assert.equal(subscriptionChargeCents(hydrate), 3900);
    assert.equal(subscriptionMonthlyCents(hydrate), 3900);
  });

  it('separates the billed amount from the monthly-normalized amount', () => {
    const annual = sub([{ unit_amount: 42900, interval: 'year' }]);
    assert.equal(subscriptionChargeCents(annual), 42900);
    assert.equal(subscriptionMonthlyCents(annual), 3575);
  });

  it('sums multiple line items', () => {
    const withDispenser = sub([
      { unit_amount: 3900, interval: 'month' },
      { unit_amount: 500, interval: 'month' },
    ]);
    assert.equal(subscriptionMonthlyCents(withDispenser), 4400);
  });
});

describe('totalsFor', () => {
  it('counts only active and trialing toward MRR', () => {
    const totals = totalsFor([
      { status: 'active', monthlyCents: 3900 },
      { status: 'trialing', monthlyCents: 3900 },
      { status: 'past_due', monthlyCents: 3900 },
      { status: 'canceled', monthlyCents: 3900 },
      { status: 'paused', monthlyCents: 3900 },
    ]);
    assert.equal(totals.mrrCents, 7800);
    assert.equal(totals.active, 1);
    assert.equal(totals.trialing, 1);
    assert.equal(totals.pastDue, 1);
    assert.equal(totals.paused, 1);
    assert.equal(totals.canceled, 1);
    assert.equal(totals.total, 5);
  });

  it('is all zeroes for an account with no subscriptions', () => {
    const totals = totalsFor([]);
    assert.equal(totals.mrrCents, 0);
    assert.equal(totals.total, 0);
  });

  it('groups unpaid and incomplete with past due', () => {
    const totals = totalsFor([
      { status: 'unpaid', monthlyCents: 100 },
      { status: 'incomplete', monthlyCents: 100 },
    ]);
    assert.equal(totals.pastDue, 2);
    assert.equal(totals.mrrCents, 0);
  });
});

describe('subscriptionPeriodEnd', () => {
  const when = Math.floor(Date.parse('2026-09-25T00:00:00Z') / 1000);

  it('reads the field from the subscription', () => {
    const end = subscriptionPeriodEnd(
      sub([{ unit_amount: 3900, interval: 'month' }], { current_period_end: when })
    );
    assert.equal(end?.toISOString(), '2026-09-25T00:00:00.000Z');
  });

  it('falls back to the subscription item when Stripe moves the field', () => {
    const s = sub([{ unit_amount: 3900, interval: 'month' }]);
    (s.items.data[0] as unknown as { current_period_end: number }).current_period_end = when;
    assert.equal(subscriptionPeriodEnd(s)?.toISOString(), '2026-09-25T00:00:00.000Z');
  });

  it('is null when neither location has a date', () => {
    assert.equal(subscriptionPeriodEnd(sub([{ unit_amount: 3900, interval: 'month' }])), null);
  });
});

describe('fromUnix', () => {
  it('converts seconds to a Date', () => {
    assert.equal(fromUnix(0), null);
    assert.equal(fromUnix(null), null);
    assert.equal(fromUnix(undefined), null);
    assert.equal(fromUnix(1_700_000_000)?.getTime(), 1_700_000_000_000);
  });
});
