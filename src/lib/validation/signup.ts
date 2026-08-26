import { z } from 'zod';
import { contactFieldsSchema, hasUsableEmail, hasUsablePhone } from './delivery-request';

/**
 * The subscription signup flow, validated identically on the client (inline
 * errors) and on the server (source of truth). Prices are NEVER part of this
 * input — the server reprices everything from the database.
 */

export const billingChoices = ['monthly', 'annual'] as const;
export type BillingChoice = (typeof billingChoices)[number];

export const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/**
 * Contact details for a recurring water-delivery signup.
 *
 * Stricter than the marketing lead form on purpose. A subscription commits us
 * to driving to an address every week, so all three of address, phone and
 * email are required rather than "a phone number or an email":
 *   • address + city + ZIP — the driver cannot deliver without them;
 *   • phone — the night-before delivery text, and the only way to reach
 *     someone at the door;
 *   • email — the Stripe receipt and billing correspondence.
 * Delivery notes stay optional; most doors don't need them.
 */
export const signupContactSchema = contactFieldsSchema.superRefine((value, ctx) => {
  if (!hasUsablePhone(value.phone)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['phone'],
      message: value.phone
        ? 'That phone number doesn’t look complete.'
        : 'Add a mobile number — we text you the night before every delivery.',
    });
  }
  if (!hasUsableEmail(value.email)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['email'],
      message: value.email
        ? 'That email address doesn’t look right.'
        : 'Add an email so we can send your receipt and billing updates.',
    });
  }
});

export const signupSchema = z.object({
  zip: z.string().trim().regex(/^\d{5}$/, 'Enter a 5-digit ZIP code.'),
  planKey: z.string().trim().min(1).max(40),
  billing: z.enum(billingChoices).default('monthly'),
  /** One-time deliveries only: how many jugs to bring. */
  oneTimeJugs: z.number().int().min(1).max(12).optional(),
  /** 0=Sun..6=Sat; null = "whichever day the route runs". */
  preferredDay: z.number().int().min(0).max(6).nullable().optional(),
  addDispenserRental: z.boolean().optional(),
  referralCode: z.string().trim().max(20).optional().or(z.literal('')),
  contact: signupContactSchema,
  /** Honeypot — humans never see the field, so any value means a bot. */
  website: z.string().max(200).optional(),
});

export type SignupInput = z.infer<typeof signupSchema>;

export type SignupSuccessVariant = 'subscription' | 'one_time' | 'quote';

export type SignupResult =
  | { ok: true; next: 'checkout'; url: string }
  | { ok: true; next: 'done'; variant: SignupSuccessVariant }
  | { ok: false; error: 'validation' | 'referral' | 'unserviceable' | 'server'; message: string };
