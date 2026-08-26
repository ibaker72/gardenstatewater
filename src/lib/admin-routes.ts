/**
 * The admin app's canonical URLs.
 *
 * Historical note — the reason /admin used to 404:
 * the admin pages live in the `src/app/(admin)/` **route group**. Parentheses
 * make a folder organizational only: it groups pages under one layout without
 * contributing a URL segment. So `(admin)/dashboard/page.tsx` has always
 * served at `/dashboard`, never `/admin/dashboard`, and `/admin` itself
 * matched no route at all — Next.js rendered its default 404.
 *
 * Rather than move every page (which would break the owner's existing
 * bookmarks and every internal link), `/admin` and `/admin/*` are served as
 * redirects onto these canonical paths. The list below is the allowlist for
 * that redirect, so `/admin/<anything-else>` lands on the dashboard instead of
 * bouncing the owner to an unrelated public page.
 */

/** Where `/admin` itself sends the owner. */
export const ADMIN_HOME = '/dashboard';

/** First path segments that belong to the admin app. */
export const ADMIN_SECTIONS = [
  'dashboard',
  'customers',
  'orders',
  'routes',
  'invoices',
  'subscriptions',
  'pricing',
  'inventory',
  'reports',
  'requests',
  'settings',
] as const;

export type AdminSection = (typeof ADMIN_SECTIONS)[number];

function isAdminSection(value: string): value is AdminSection {
  return (ADMIN_SECTIONS as readonly string[]).includes(value);
}

/**
 * Map the segments captured under `/admin/...` onto the canonical admin URL.
 *
 * `['customers', 'abc123']` → `/customers/abc123`. Anything whose first
 * segment isn't a known admin section → the dashboard, so a stale or mistyped
 * link can never redirect out of the admin app.
 */
export function canonicalAdminPath(segments: string[] | undefined): string {
  const [first, ...rest] = segments ?? [];
  if (!first || !isAdminSection(first)) return ADMIN_HOME;
  return ['', first, ...rest.map(encodeURIComponent)].join('/');
}
