-- Phase 4: safe branch invitations, one-time cancellation codes and archival.
-- Invitation codes intentionally have no expiry. Branch removal is a soft archive.

BEGIN;

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_shops_active_business
  ON shops (business_id)
  WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS business_branch_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  invitation_code_hash TEXT NOT NULL UNIQUE,
  cancellation_code_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'redeemed', 'cancelled')),
  redeemed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  redeemed_shop_id UUID REFERENCES shops(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  redeemed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  CHECK (
    (status = 'pending' AND redeemed_at IS NULL AND cancelled_at IS NULL) OR
    (status = 'redeemed' AND redeemed_at IS NOT NULL AND cancelled_at IS NULL) OR
    (status = 'cancelled' AND cancelled_at IS NOT NULL AND redeemed_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_branch_invites_business_status
  ON business_branch_invitations (business_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS branch_removal_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_branch_removal_challenges_shop
  ON branch_removal_challenges (business_id, shop_id, expires_at DESC);

COMMIT;
