'use server';

import { z } from 'zod';
import { sendEmail } from '@/lib/email';
import { getOwnerEmail } from '@/lib/env';
import { siteConfig } from '@/config/site-config';

/**
 * Relaunch notification list for the pause page (see src/lib/site-pause.ts).
 *
 * It rides the notification pipeline the waitlist already uses — the address
 * is emailed to the owner and recorded in `notifications_log` — rather than
 * adding a mailing-list dependency or a schema change for a temporary state.
 * (`waitlist_entries` can't hold these: it requires a phone number and a ZIP,
 * and this form asks for neither.) Nothing here creates a customer, an
 * order, or any commercial record.
 */

const relaunchSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .max(200)
    .email('That email address doesn’t look right.'),
  /** Honeypot: humans never see it, so any value means a bot. */
  website: z.string().max(200).optional(),
});

export type RelaunchNotifyResult = { ok: true } | { ok: false; message: string };

export async function joinRelaunchList(input: {
  email: string;
  website?: string;
}): Promise<RelaunchNotifyResult> {
  const parsed = relaunchSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Please check that address and try again.',
    };
  }
  const { email, website } = parsed.data;
  if (website) return { ok: true }; // bot decoy

  try {
    const ownerEmail = getOwnerEmail();
    if (!ownerEmail) {
      // No owner mailbox configured — don't fail the visitor, but leave a
      // trace so the signup isn't silently lost.
      console.warn(`[relaunch] OWNER_EMAIL unset; relaunch signup not recorded: ${email}`);
      return { ok: true };
    }
    await sendEmail({
      to: ownerEmail,
      subject: `Relaunch list signup: ${email}`,
      body: `${email} asked to be notified when ${siteConfig.businessName} starts delivering again.\n\nThey signed up from the paused site.`,
      type: 'OTHER',
    });
    return { ok: true };
  } catch (error) {
    console.error('[relaunch] signup failed:', error);
    return { ok: false, message: 'We could not save that just now. Please try again in a moment.' };
  }
}
