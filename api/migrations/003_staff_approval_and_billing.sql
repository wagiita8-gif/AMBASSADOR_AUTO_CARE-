-- Phase 5 foundation: owner-approved staff access and business trial/billing identity.
-- Apply only after migrations 001 and 002 on a verified staging restore.

BEGIN;

ALTER TABLE shop_users
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'shop_users_status_check'
      AND conrelid = 'shop_users'::regclass
  ) THEN
    ALTER TABLE shop_users
      ADD CONSTRAINT shop_users_status_check
      CHECK (status IN ('pending', 'active', 'rejected', 'suspended'));
  END IF;
END $check$;

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'trial',
  ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS monthly_price_kes INTEGER;

DO $billing_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_billing_status_check'
      AND conrelid = 'businesses'::regclass
  ) THEN
    ALTER TABLE businesses
      ADD CONSTRAINT businesses_billing_status_check
      CHECK (billing_status IN ('trial', 'active', 'past_due', 'cancelled', 'free'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_monthly_price_kes_check'
      AND conrelid = 'businesses'::regclass
  ) THEN
    ALTER TABLE businesses
      ADD CONSTRAINT businesses_monthly_price_kes_check
      CHECK (monthly_price_kes IS NULL OR monthly_price_kes IN (50, 70));
  END IF;
END $billing_check$;

-- Existing non-exempt businesses receive a 14-day trial from migration time.
UPDATE businesses
SET trial_started_at = COALESCE(trial_started_at, NOW()),
    trial_ends_at = COALESCE(trial_ends_at, NOW() + INTERVAL '14 days')
WHERE billing_exempt = FALSE;

-- The original Ambassadors business is identified by its immutable existing shop UUID,
-- never by its display name. Every current/future branch linked to this business is free.
UPDATE businesses b
SET billing_exempt = TRUE,
    billing_status = 'free',
    trial_started_at = NULL,
    trial_ends_at = NULL,
    monthly_price_kes = NULL
FROM shops s
WHERE s.id = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824'
  AND s.business_id = b.id;

CREATE INDEX IF NOT EXISTS idx_shop_users_pending_approval
  ON shop_users (shop_id, created_at)
  WHERE status = 'pending';

COMMIT;
