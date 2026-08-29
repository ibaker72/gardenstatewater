import { NextRequest, NextResponse } from 'next/server';
import { getAppUrl } from '@/lib/env';
import { prisma } from '@/lib/prisma';
import { checkoutUrlForInvoice } from '@/lib/stripe';
import { isSitePaused, pausedApiResponse } from '@/lib/site-pause';

export const dynamic = 'force-dynamic';

/** Public payment entry point used in invoice emails and the customer portal. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ invoiceId: string }> },
) {
  // Pause mode: this is a public endpoint that opens a Stripe Checkout
  // session, so it closes with the rest of commerce. Invoices, balances, and
  // payment history are untouched — the owner can still take payment from
  // the admin app, and refunds/webhooks are unaffected.
  if (isSitePaused()) return pausedApiResponse();

  const { invoiceId } = await params;
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { customer: true },
  });
  if (!invoice) {
    return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
  }

  const appUrl = getAppUrl();
  const url = await checkoutUrlForInvoice(invoice.id).catch((e) => {
    console.error(
      `[pay] Stripe checkout failed for invoice ${invoice.id}: ${e instanceof Error ? e.message : e}`
    );
    return null;
  });
  if (url) return NextResponse.redirect(url);

  // Stripe not configured or nothing due — send them to their portal instead.
  return NextResponse.redirect(`${appUrl}/portal/${invoice.customer.portalToken}`);
}
