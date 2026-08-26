import { redirect } from 'next/navigation';
import { ADMIN_HOME } from '@/lib/admin-routes';

/**
 * `/admin` — the URL the owner actually types.
 *
 * The admin app lives under the `(admin)` route group, which contributes no
 * URL segment, so this path matched nothing and returned Next.js's default
 * 404. It now redirects to the real admin home.
 *
 * Auth is unchanged and still enforced upstream in `src/proxy.ts`: `/admin`
 * is not in PUBLIC_PREFIXES, so a signed-out visitor is sent to
 * `/login?next=/admin` and only ever reaches this redirect as the owner.
 */
export const dynamic = 'force-dynamic';

export const metadata = { robots: { index: false, follow: false } };

export default function AdminIndexPage() {
  redirect(ADMIN_HOME);
}
