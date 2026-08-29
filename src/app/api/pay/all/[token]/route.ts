import { NextRequest, NextResponse } from 'next/server';
import { getAppUrl } from '@/lib/env';
import { prisma } from '@/lib/prisma';
import { checkoutUrlForBalance } from '@/lib/stripe';
import { isSitePaused, pausedApiResponse } from '@/lib/site-pause';

export const dynamic = 'force-dynamic';

/** "Pay All" entry point — authorized by the unguessable portal token. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  // Pause mode: closed with the rest of the public Stripe surface. Balances
  // and history stay exactly as they are, and the portal shows the existing
  // "pay at your next delivery" copy instead of a dead button.
  if (isSitePaused()) return pausedApiResponse();

  const { token } = await params;
  const customer = await prisma.customer.findUnique({ where: { portalToken: token } });
  if (!customer || !customer.portalAccess) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const url = await checkoutUrlForBalance(customer.id).catch((e) => {
    console.error(
      `[pay] Balance checkout failed for customer ${customer.id}: ${e instanceof Error ? e.message : e}`
    );
    return null;
  });
  if (url) return NextResponse.redirect(url);

  // Stripe not configured or nothing due — back to their bill page.
  return NextResponse.redirect(`${getAppUrl()}/portal/${token}/pay`);
}
