import Link from 'next/link';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { listSubscriptions, type SubscriptionRow } from '@/lib/stripe-subscriptions';
import { syncSubscriptionsToCrm } from '@/server/actions/subscriptions';
import { money, shortDate } from '@/lib/format';
import { SUBSCRIPTION_STATUS_LABELS, SUBSCRIPTION_STATUS_TONE } from '@/lib/subscriptions';
import { Badge, EmptyState, PageHeader, StatCard } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Subscriptions — the recurring side of the business.
 *
 * Reads live from Stripe rather than from the mirror columns on `Customer`,
 * so the page is correct even for a subscription created before those columns
 * existed or whose webhook delivery was missed. Nothing here mutates Stripe:
 * no plan is changed, canceled, or refunded from this screen.
 */
export default async function SubscriptionsPage() {
  const result = await listSubscriptions();

  if (result.status === 'unconfigured') {
    return (
      <>
        <PageHeader title="Subscriptions" subtitle="Recurring plans billed through Stripe" />
        <EmptyState
          title="Stripe isn’t configured on this deployment"
          hint="Set STRIPE_SECRET_KEY in your environment (Vercel → Settings → Environment Variables) and redeploy. Cash, Venmo and CashApp payments keep working without it."
        />
      </>
    );
  }

  if (result.status === 'error') {
    // Headline reflects what actually went wrong. "Could not reach Stripe" is
    // wrong — and misleads whoever is debugging — when Stripe answered
    // perfectly well and rejected the request.
    const heading =
      result.kind === 'connection'
        ? 'Could not reach Stripe'
        : result.kind === 'auth'
          ? 'Stripe rejected this deployment’s key'
          : 'Stripe returned an error while loading subscriptions';

    return (
      <>
        <PageHeader title="Subscriptions" subtitle="Recurring plans billed through Stripe" />
        <div className="card border-red-200 p-5 dark:border-red-900/60">
          <div className="flex items-center gap-2 font-medium text-red-700 dark:text-red-400">
            <AlertTriangle size={18} /> {heading}
          </div>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{result.message}</p>
          {result.kind === 'api' && (
            <p className="mt-2 text-sm text-slate-500">
              This one is on us, not on your Stripe account — the full error is in the server logs
              (search “[subscriptions]”).
            </p>
          )}
          {result.requestId && (
            <p className="mt-2 text-xs text-slate-500">
              Stripe request <code className="font-mono">{result.requestId}</code>
            </p>
          )}
          <p className="mt-2 text-sm text-slate-500">
            Your subscriptions and customer data are untouched — this page only reads.
          </p>
        </div>
      </>
    );
  }

  const { rows, totals, degraded } = result;
  const needsFulfillmentInfo = rows.filter(
    (r) => isLive(r.status) && !hasFulfillmentInfo(r)
  );

  return (
    <>
      <PageHeader
        title="Subscriptions"
        subtitle={`${totals.total} subscription${totals.total === 1 ? '' : 's'} in Stripe · read-only`}
        actions={
          <form action={syncSubscriptionsToCrm}>
            <button type="submit" className="btn-secondary">
              <RefreshCw size={16} /> Sync to CRM
            </button>
          </form>
        }
      />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="MRR"
          value={money(totals.mrrCents / 100)}
          sub="Active + trialing, annual plans ÷ 12"
          tone="good"
        />
        <StatCard label="Active" value={totals.active} sub={`${totals.trialing} trialing`} />
        <StatCard
          label="Past due"
          value={totals.pastDue}
          sub="Failed or unpaid"
          tone={totals.pastDue > 0 ? 'bad' : 'default'}
        />
        <StatCard
          label="Paused"
          value={totals.paused}
          tone={totals.paused > 0 ? 'warn' : 'default'}
        />
        <StatCard label="Canceled" value={totals.canceled} />
      </div>

      {degraded && (
        <div className="card mb-5 border-amber-300 p-4 dark:border-amber-800">
          <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle size={18} /> Subscriptions aren’t linked to customers yet
          </div>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            The Stripe figures below are accurate, but the customer columns can’t be read — apply
            <code className="mx-1 rounded bg-slate-100 px-1 dark:bg-navy-800">
              supabase/migrations/0007_stripe_subscriptions.sql
            </code>
            in the Supabase SQL editor, then press “Sync to CRM”. It only adds nullable columns; no
            existing data is touched.
          </p>
        </div>
      )}

      {needsFulfillmentInfo.length > 0 && (
        <div className="card mb-5 border-amber-300 p-4 dark:border-amber-800">
          <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle size={18} /> {needsFulfillmentInfo.length} live subscription
            {needsFulfillmentInfo.length === 1 ? '' : 's'} can’t be delivered yet
          </div>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            These are being billed but are missing a delivery address or phone number in the CRM.
            Open each one and fill in what’s missing before the next route runs.
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {needsFulfillmentInfo.map((r) => (
              <li key={r.subscriptionId}>
                <SubscriberName row={r} />{' '}
                <span className="text-slate-500">— missing {missingBits(r).join(' and ')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState
          title="No subscriptions yet"
          hint="Subscriptions created through the website signup will appear here automatically."
        />
      ) : (
        <div className="card overflow-x-auto">
          <table className="table-base min-w-[1040px]">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Contact</th>
                <th>Delivery address</th>
                <th>Plan</th>
                <th>Status</th>
                <th className="text-right">Billed</th>
                <th>Next renewal</th>
                <th>Stripe IDs</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.subscriptionId}>
                  <td>
                    <SubscriberName row={row} />
                    {row.customer && (
                      <div className="text-xs text-slate-500">
                        {row.customer.planJugs} jug{row.customer.planJugs === 1 ? '' : 's'} per
                        delivery
                      </div>
                    )}
                  </td>
                  <td className="text-xs">
                    <div>{row.customer?.email ?? row.stripeEmail ?? <Missing>email</Missing>}</div>
                    <div>{row.customer?.phone ?? <Missing>phone</Missing>}</div>
                  </td>
                  <td className="text-xs">
                    {row.customer?.address ? (
                      <>
                        <div>{row.customer.address}</div>
                        <div className="text-slate-500">
                          {[row.customer.city, row.customer.state, row.customer.zip]
                            .filter(Boolean)
                            .join(' ')}
                        </div>
                        {row.customer.deliveryNotes && (
                          <div className="mt-0.5 italic text-slate-500">
                            “{row.customer.deliveryNotes}”
                          </div>
                        )}
                      </>
                    ) : (
                      <Missing>address</Missing>
                    )}
                  </td>
                  <td>
                    <div>{row.planName}</div>
                    {row.planKey && <div className="text-xs text-slate-500">{row.planKey}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <Badge tone={SUBSCRIPTION_STATUS_TONE[row.status] ?? 'slate'}>
                      {SUBSCRIPTION_STATUS_LABELS[row.status] ?? row.status}
                    </Badge>
                    {row.cancelAtPeriodEnd && row.status !== 'canceled' && (
                      <div className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                        cancels at period end
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right tabular-nums">
                    {money(row.chargeCents / 100)}
                    <div className="text-xs text-slate-500">
                      /{row.interval ?? '—'}
                      {row.interval === 'year' && (
                        <> · {money(row.monthlyCents / 100)}/mo</>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap">
                    {row.status === 'canceled' ? (
                      <span className="text-slate-500">
                        ended {shortDate(row.canceledAt)}
                      </span>
                    ) : (
                      shortDate(row.currentPeriodEnd)
                    )}
                  </td>
                  <td className="font-mono text-[11px] leading-relaxed text-slate-500">
                    <div>{row.stripeCustomerId ?? '—'}</div>
                    <div>{row.subscriptionId}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-4 text-xs text-slate-500">
        Stripe is the source of truth for every figure above. “Sync to CRM” copies the current
        status, amount and renewal date onto each matched customer record — it never changes
        anything in Stripe.
      </p>
    </>
  );
}

/** Statuses where the customer is on the hook for deliveries right now. */
function isLive(status: string) {
  return status === 'active' || status === 'trialing' || status === 'past_due';
}

function hasFulfillmentInfo(row: SubscriptionRow) {
  return Boolean(row.customer?.address && row.customer?.phone);
}

function missingBits(row: SubscriptionRow): string[] {
  const missing: string[] = [];
  if (!row.customer) return ['a linked CRM customer'];
  if (!row.customer.address) missing.push('a delivery address');
  if (!row.customer.phone) missing.push('a phone number');
  return missing;
}

function SubscriberName({ row }: { row: SubscriptionRow }) {
  if (!row.customer) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
        <ExternalLink size={13} />
        {row.stripeEmail ?? 'Unmatched Stripe customer'}
      </span>
    );
  }
  return (
    <Link href={`/customers/${row.customer.id}`} className="font-medium hover:underline">
      {row.customer.name}
    </Link>
  );
}

function Missing({ children }: { children: React.ReactNode }) {
  return <span className="text-amber-600 dark:text-amber-400">no {children}</span>;
}
