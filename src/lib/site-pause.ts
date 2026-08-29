import { NextResponse } from 'next/server';
import { cleanEnv } from './env';

/**
 * Maintenance mode for the public storefront.
 *
 * `SITE_PAUSED=true` takes the business off the market without touching a
 * single record: the storefront serves the pause page, every purchase path
 * refuses server-side, and nothing else changes. Unset it (or set it to
 * false) and the site comes back exactly as it was — customers, Stripe data,
 * invoices, and the admin app are never involved.
 *
 * Server-only on purpose: there is no NEXT_PUBLIC_ twin, so the flag can be
 * flipped without the value being baked into client bundles. Every consumer
 * — server components, server actions, route handlers, and the proxy (Vercel
 * exposes plain env vars to middleware) — reads it from here, so pause logic
 * has exactly one definition.
 */

/** Where the proxy sends public storefront traffic while paused. */
export const PAUSE_PATH = '/paused';

/** The JSON body every blocked commerce endpoint returns. */
export const PAUSED_API_MESSAGE = 'Garden State Water is temporarily not accepting new orders.';

/** The same condition in the site's voice, for anything customer-facing. */
export const PAUSED_CUSTOMER_MESSAGE =
  'We’ve temporarily paused new deliveries while we improve our supply and operations — we’re not taking new orders right now. Please check back soon.';

/** True when the operator has switched the storefront into pause mode. */
export function isSitePaused(): boolean {
  // A static `process.env.X` reference so the value is available to the edge
  // proxy bundle too; cleanEnv strips the quotes a dashboard paste adds.
  const value = cleanEnv(process.env.SITE_PAUSED)?.toLowerCase();
  return value === 'true' || value === '1';
}

/**
 * The public storefront — every path whose job is to sell. These render the
 * pause page while paused. Everything else keeps working: the customer
 * portal, the legal pages, the owner login and admin app, and all of /api
 * (Stripe webhooks, cron, health, portal auth) — see `PUBLIC_PREFIXES` and
 * the pause check in src/proxy.ts.
 */
const STOREFRONT_PREFIXES = ['/', '/signup', '/water-delivery'];

/** Does this path belong to the storefront the pause page stands in for? */
export function isPausedStorefrontPath(pathname: string): boolean {
  return STOREFRONT_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

/**
 * The 503 a commerce endpoint returns while the site is paused. Deliberately
 * not a 4xx: nothing is wrong with the request, the service is closed for
 * now — and `Retry-After` says so rather than implying it's permanent.
 */
export function pausedApiResponse() {
  return NextResponse.json(
    { error: PAUSED_API_MESSAGE },
    {
      status: 503,
      headers: { 'Retry-After': '86400', 'Cache-Control': 'no-store' },
    }
  );
}
