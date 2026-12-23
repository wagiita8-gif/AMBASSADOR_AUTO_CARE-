-- Phase 5 foundation: owner-approved staff access and business trial/billing identity.
-- Apply only after migrations 001 and 002 on a verified staging restore.

BEGIN;

CREATE TABLE IF NOT EXISTS staff_account_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  business_id UUID REFERENCES businesses(id) ON DELETE RESTRICT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, user_id),
  CHECK (
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
    (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_staff_account_approvals_pending
  ON staff_account_approvals (shop_id, created_at)
  WHERE status = 'pending';

-- Preserve access for existing staff. Only accounts created after this
-- migration are subject to the new owner-approval workflow.
INSERT INTO staff_account_approvals
  (shop_id, user_id, business_id, requested_by, status, reviewed_by, reviewed_at)
SELECT su.shop_id, su.user_id, s.business_id, su.user_id,
       'approved', su.user_id, NOW()
FROM shop_users su
JOIN shops s ON s.id = su.shop_id
WHERE su.role = 'staff'
ON CONFLICT (shop_id, user_id) DO NOTHING;

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'trial',
  ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS monthly_price_kes INTEGER DEFAULT 50,
  ADD COLUMN IF NOT EXISTS additional_branch_discount_kes INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS branch_discount_after_count INTEGER NOT NULL DEFAULT 3;

ALTER TABLE businesses
  ALTER COLUMN trial_started_at SET DEFAULT NOW(),
  ALTER COLUMN trial_ends_at SET DEFAULT (NOW() + INTERVAL '14 days');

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
      CHECK (monthly_price_kes IS NULL OR monthly_price_kes = 50);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_branch_discount_check'
      AND conrelid = 'businesses'::regclass
  ) THEN
    ALTER TABLE businesses
      ADD CONSTRAINT businesses_branch_discount_check
      CHECK (additional_branch_discount_kes BETWEEN 0 AND 50
             AND branch_discount_after_count >= 1);
  END IF;
END $billing_check$;

-- Existing non-exempt businesses receive a 14-day trial from migration time.
UPDATE businesses
SET trial_started_at = COALESCE(trial_started_at, NOW()),
    trial_ends_at = COALESCE(trial_ends_at, NOW() + INTERVAL '14 days')
WHERE billing_exempt = FALSE;

UPDATE businesses
SET monthly_price_kes = 50,
    additional_branch_discount_kes = 10,
    branch_discount_after_count = 3
WHERE billing_exempt = FALSE;

-- Identify the original Ambassadors business by its immutable shop UUID,
-- never by its display name. All branches under this business remain exempt.
UPDATE businesses b
SET billing_exempt = TRUE,
    billing_status = 'free',
    trial_started_at = NULL,
    trial_ends_at = NULL,
    monthly_price_kes = NULL
FROM shops s
WHERE s.id = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824'
  AND s.business_id = b.id;

COMMIT;
