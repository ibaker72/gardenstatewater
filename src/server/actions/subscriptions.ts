'use server';

import { revalidatePath } from 'next/cache';
import { getStripe } from '@/lib/stripe';
import { syncSubscriptionToCustomer } from '@/lib/stripe-subscriptions';

/**
 * Copy every Stripe subscription's current state onto its matched CRM
 * customer (status, amount, interval, next renewal, Stripe ids).
 *
 * Strictly one-directional: it reads from Stripe and writes to our database.
 * No Stripe object is created, modified, canceled or refunded, so running it
 * against the live account cannot affect a paying customer's plan.
 *
 * The Subscriptions page reads live from Stripe and doesn't need this — the
 * mirror is what lets other screens (customer profiles, future delivery
 * scheduling) show subscription state without an API call, and it backfills
 * subscriptions that predate the mirror columns.
 */
export async function syncSubscriptionsToCrm() {
  const stripe = getStripe();
  if (!stripe) return;

  const subscriptions = await stripe.subscriptions
    .list({ status: 'all', limit: 100, expand: ['data.customer'] })
    .autoPagingToArray({ limit: 200 });

  let linked = 0;
  let unmatched = 0;
  for (const subscription of subscriptions) {
    const customerId = await syncSubscriptionToCustomer(subscription).catch((e) => {
      console.error(
        `[subscriptions] Sync failed for ${subscription.id}: ${
          e instanceof Error ? e.message : e
        }`
      );
      return null;
    });
    if (customerId) linked++;
    else unmatched++;
  }
  console.log(`[subscriptions] Synced ${linked} subscription(s); ${unmatched} unmatched.`);

  revalidatePath('/subscriptions');
  revalidatePath('/customers');
  revalidatePath('/dashboard');
}
