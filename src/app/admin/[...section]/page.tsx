import { redirect } from 'next/navigation';
import { canonicalAdminPath } from '@/lib/admin-routes';

/**
 * `/admin/<section>/...` → the canonical admin URL for that section.
 *
 * Keeps every `/admin/...` bookmark and hand-typed link working now that
 * `/admin` exists, without duplicating a single admin page: the pages
 * themselves stay in the `(admin)` route group at `/dashboard`, `/customers`,
 * and so on. Unknown sections fall back to the dashboard.
 *
 * Like `/admin`, this is behind the owner auth wall in `src/proxy.ts`.
 */
export const dynamic = 'force-dynamic';

export const metadata = { robots: { index: false, follow: false } };

export default async function AdminSectionPage({
  params,
}: {
  params: Promise<{ section?: string[] }>;
}) {
  const { section } = await params;
  redirect(canonicalAdminPath(section));
}
