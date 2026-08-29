import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Droplets, Mail, Phone } from 'lucide-react';
import { getConfig } from '@/lib/pricing';
import { publicEmail, publicPhone, siteConfig } from '@/config/site-config';
import { isSitePaused } from '@/lib/site-pause';
import { RelaunchNotifyForm } from '@/components/marketing/relaunch-notify-form';

export const dynamic = 'force-dynamic';

const TITLE = 'Garden State Water | Service Temporarily Paused';
const DESCRIPTION =
  'Garden State Water is temporarily pausing new delivery subscriptions while we improve our operations. Check back for service updates.';

/**
 * Metadata for every storefront URL while paused — the proxy rewrites them
 * all here, so the canonical points back at the homepage rather than letting
 * one page of copy compete with itself across a dozen town URLs.
 */
export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: '/',
    siteName: siteConfig.businessName,
    type: 'website',
    locale: 'en_US',
    images: [{ url: '/og.png', width: 1200, height: 630, alt: siteConfig.businessName }],
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION, images: ['/og.png'] },
};

// This page shares the app shell with the dark-mode admin — force light.
const forceLight = `document.documentElement.classList.remove('dark');`;

/**
 * The maintenance page shown across the public storefront while
 * SITE_PAUSED=true (see src/lib/site-pause.ts). Reached by rewrite, so it
 * answers 200 at the visitor's original URL — no fake 404, no redirect off
 * the domain, branding and metadata intact.
 *
 * Contact details are the ones already configured in Settings; nothing is
 * invented and no customer information is ever shown here.
 */
export default async function PausedPage() {
  // Not paused? Nobody should land here — send them to the real site.
  if (!isSitePaused()) redirect('/');

  // Fail-soft: the page must render complete even with the database down.
  const config = await getConfig().catch(() => null);
  const supportEmail = publicEmail(config?.businessEmail);
  const supportPhone = publicPhone(config?.businessPhone);
  const contactLink =
    'inline-flex min-h-11 items-center gap-2 rounded-xl border border-brand-line bg-white px-4 py-2.5 text-[15px] font-semibold text-brand-navy transition-colors hover:border-brand-blue hover:bg-brand-mist focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue';
  const quietLink =
    'rounded text-brand-ink underline-offset-2 transition-colors hover:text-brand-navy hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue';

  return (
    <div
      style={{ colorScheme: 'light' }}
      className="flex min-h-screen flex-col bg-brand-mist font-sans text-brand-navy"
    >
      <script dangerouslySetInnerHTML={{ __html: forceLight }} />

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-5 py-14 sm:px-8 sm:py-20">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-blue shadow-lg shadow-brand-blue/20">
            <Droplets size={26} className="text-white" aria-hidden="true" />
          </span>
          <span className="leading-tight">
            <span className="block text-lg font-bold">{siteConfig.businessName}</span>
            <span className="block text-sm text-brand-ink">{siteConfig.tagline}</span>
          </span>
        </div>

        <section className="mt-8 rounded-3xl border border-brand-line bg-white p-6 shadow-xl shadow-brand-blue/5 sm:p-10">
          <p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand-blue">
            Service update
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            Service Temporarily Paused
          </h1>
          <p className="mt-4 text-[17px] leading-relaxed text-brand-ink">
            We’re currently pausing new deliveries while we improve our supply and operations.
            We’re working to return with a stronger and more reliable service experience.
          </p>
          <p className="mt-3 text-[15px] leading-relaxed text-brand-ink">
            Existing active subscriptions have been canceled and refunded.
          </p>

          <hr className="my-7 border-brand-line" />

          <RelaunchNotifyForm />
        </section>

        {/* Contact + existing customers */}
        <div className="mt-8 flex flex-wrap items-center gap-3">
          {supportEmail && (
            <a href={`mailto:${supportEmail}`} className={contactLink}>
              <Mail size={17} aria-hidden="true" /> {supportEmail}
            </a>
          )}
          {supportPhone && (
            <a href={`tel:${supportPhone.replace(/[^\d+]/g, '')}`} className={contactLink}>
              <Phone size={17} aria-hidden="true" /> {supportPhone}
            </a>
          )}
          <a href={siteConfig.customerPortalPath} className={contactLink}>
            Existing customer sign-in
          </a>
        </div>

        <p className="mt-10 text-[15px] font-semibold text-brand-navy">We’ll be back. 💧</p>

        <p className="mt-4 text-sm text-brand-ink">
          <a href="/privacy" className={quietLink}>
            Privacy
          </a>
          <span aria-hidden="true"> · </span>
          <a href="/terms" className={quietLink}>
            Terms
          </a>
          <span aria-hidden="true"> · </span>© {new Date().getFullYear()} {siteConfig.businessName}
        </p>
      </main>
    </div>
  );
}
