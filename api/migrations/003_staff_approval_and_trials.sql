-- Phase 5: owner-approved staff access and business trial/billing identity.
-- Apply after migrations 001 and 002 on a verified staging copy first.

BEGIN;

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'trialing',
  ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '14 days'),
  ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE;
  ADD COLUMN IF NOT EXISTS monthly_price_kes INTEGER CHECK (monthly_price_kes IS NULL OR monthly_price_kes >= 0);

DO $billing_constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_billing_status_check'
      AND conrelid = 'businesses'::regclass
  ) THEN
    ALTER TABLE businesses
      ADD CONSTRAINT businesses_billing_status_check
      CHECK (billing_status IN ('trialing', 'active', 'past_due', 'exempt'));
  END IF;
END $billing_constraint$;

-- Exemption is tied to the existing Ambassadors business identity (UUID),
-- never to a user-editable business name.
UPDATE businesses b
   SET billing_status = 'exempt',
       billing_exempt = TRUE,
       trial_started_at = NULL,
       trial_ends_at = NULL,
       updated_at = NOW()
 WHERE b.id = (
   SELECT s.business_id
   FROM shops s
   WHERE s.id = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824'
 );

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
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_staff_approvals_owner_queue
  ON staff_account_approvals (business_id, status, created_at DESC);

-- Existing staff remain authorised; only newly created staff accounts enter
-- the approval queue. Existing manager/owner memberships are unaffected.
INSERT INTO staff_account_approvals
  (shop_id, user_id, business_id, requested_by, status, reviewed_by, reviewed_at)
SELECT su.shop_id, su.user_id, s.business_id, su.user_id, 'approved', su.user_id, NOW()
FROM shop_users su
JOIN shops s ON s.id = su.shop_id
WHERE su.role = 'staff'
ON CONFLICT (shop_id, user_id) DO NOTHING;

COMMIT;
