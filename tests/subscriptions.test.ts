import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type Stripe from 'stripe';
import {
  classifyStripeError,
  fromUnix,
  planNameOf,
  productIdsIn,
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

describe('productIdsIn', () => {
  it('collects the product id behind each price', () => {
    const s = sub([{ unit_amount: 3900, interval: 'month' }]);
    s.items.data[0].price.product = 'prod_hydrate';
    assert.deepEqual(productIdsIn([s]), ['prod_hydrate']);
  });

  it('deduplicates, so N subscribers on one plan cost one lookup', () => {
    const a = sub([{ unit_amount: 3900, interval: 'month' }]);
    const b = sub([{ unit_amount: 3900, interval: 'month' }]);
    const c = sub([{ unit_amount: 6900, interval: 'month' }]);
    a.items.data[0].price.product = 'prod_hydrate';
    b.items.data[0].price.product = 'prod_hydrate';
    c.items.data[0].price.product = 'prod_family';
    assert.deepEqual(productIdsIn([a, b, c]).sort(), ['prod_family', 'prod_hydrate']);
  });

  it('ignores an already-expanded product object and empty input', () => {
    const s = sub([{ unit_amount: 3900, interval: 'month' }]);
    (s.items.data[0].price as { product: unknown }).product = { id: 'prod_x', name: 'Hydrate' };
    assert.deepEqual(productIdsIn([s]), []);
    assert.deepEqual(productIdsIn([]), []);
  });
});

describe('planNameOf', () => {
  const withProductId = () => {
    const s = sub([{ unit_amount: 3900, interval: 'month' }], { metadata: { planKey: 'hydrate' } });
    s.items.data[0].price.product = 'prod_hydrate';
    return s;
  };

  it('uses the separately-resolved product name', () => {
    const names = new Map([['prod_hydrate', 'Hydrate plan — Garden State Water']]);
    assert.equal(planNameOf(withProductId(), names), 'Hydrate plan — Garden State Water');
  });

  it('falls back to the price nickname when the product could not be loaded', () => {
    const s = withProductId();
    (s.items.data[0].price as { nickname?: string }).nickname = 'Hydrate';
    assert.equal(planNameOf(s, new Map()), 'Hydrate');
  });

  it('falls back to the checkout plan key when there is no nickname either', () => {
    assert.equal(planNameOf(withProductId(), new Map()), 'hydrate');
  });

  it('still reads an expanded product object if one is present', () => {
    const s = sub([{ unit_amount: 3900, interval: 'month' }]);
    (s.items.data[0].price as { product: unknown }).product = { id: 'p', name: 'Family plan' };
    assert.equal(planNameOf(s), 'Family plan');
  });

  it('never returns empty', () => {
    assert.equal(planNameOf(sub([{ unit_amount: 3900, interval: 'month' }])), 'Subscription');
  });
});

describe('classifyStripeError', () => {
  const err = (type: string, requestId?: string) =>
    Object.assign(new Error('raw stripe detail'), { type, requestId });

  it('treats a connection failure as unreachable', () => {
    const failure = classifyStripeError(err('StripeConnectionError'));
    assert.equal(failure.kind, 'connection');
    assert.match(failure.message, /could not reach stripe/i);
  });

  it('treats a rejected key as an auth failure', () => {
    assert.equal(classifyStripeError(err('StripeAuthenticationError')).kind, 'auth');
    assert.equal(classifyStripeError(err('StripePermissionError')).kind, 'auth');
  });

  it('reports a bad request as an API error, not as unreachable', () => {
    // The expansion-depth bug landed here: Stripe answered fine and rejected
    // the request, so "could not reach Stripe" was the wrong story.
    const failure = classifyStripeError(err('StripeInvalidRequestError'));
    assert.equal(failure.kind, 'api');
    assert.equal(failure.message, 'Stripe returned an error while loading subscriptions.');
  });

  it('never leaks the raw Stripe message into the operator-facing copy', () => {
    const raw = 'You cannot expand more than 4 levels of a property.';
    const failure = classifyStripeError(Object.assign(new Error(raw), { type: 'StripeInvalidRequestError' }));
    assert.ok(!failure.message.includes(raw));
    assert.ok(!failure.message.includes('sk_'));
  });

  it('keeps a well-formed request id and drops anything else', () => {
    assert.equal(classifyStripeError(err('StripeAPIError', 'req_abc123')).requestId, 'req_abc123');
    assert.equal(classifyStripeError(err('StripeAPIError', 'sk_live_leak')).requestId, null);
    assert.equal(classifyStripeError(err('StripeAPIError')).requestId, null);
  });

  it('falls back to an API error for a plain throw', () => {
    assert.equal(classifyStripeError(new Error('boom')).kind, 'api');
    assert.equal(classifyStripeError(null).kind, 'api');
  });
});
