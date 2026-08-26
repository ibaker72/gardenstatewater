-- Stripe subscription mirror + webhook idempotency.
--
-- Purely additive and safe to run against the live database: every new column
-- is nullable with no default backfill, no existing column is altered or
-- dropped, and no row is written. Existing customers (including the live
-- subscriber) keep every value they already have; their Stripe columns simply
-- start NULL and are filled in by the next webhook Stripe delivers for them.

ALTER TABLE "customers"
  ADD COLUMN IF NOT EXISTS "stripeCustomerId"       TEXT,
  ADD COLUMN IF NOT EXISTS "stripeSubscriptionId"   TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionStatus"     TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionPlanKey"    TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionAmount"     DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "subscriptionInterval"   TEXT,
  ADD COLUMN IF NOT EXISTS "currentPeriodEnd"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "subscriptionStartedAt"  TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "subscriptionCanceledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastPaymentFailedAt"    TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastPaymentAt"          TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "customers_stripeCustomerId_key"
  ON "customers" ("stripeCustomerId");
CREATE UNIQUE INDEX IF NOT EXISTS "customers_stripeSubscriptionId_key"
  ON "customers" ("stripeSubscriptionId");
CREATE INDEX IF NOT EXISTS "customers_subscriptionStatus_idx"
  ON "customers" ("subscriptionStatus");

-- Processed Stripe event ids, so a redelivered webhook is a no-op.
CREATE TABLE IF NOT EXISTS "stripe_events" (
  "id"          TEXT         NOT NULL,
  "type"        TEXT         NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stripe_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "stripe_events_type_idx" ON "stripe_events" ("type");
