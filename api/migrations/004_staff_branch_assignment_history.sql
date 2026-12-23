-- Owner-controlled staff branch moves and auditable reassignment history.
-- Apply only after migrations 001, 002 and 003 on an isolated staging database.

BEGIN;

CREATE TABLE IF NOT EXISTS staff_branch_assignment_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  from_shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  to_shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  moved_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  keep_source_access BOOLEAN NOT NULL DEFAULT FALSE,
  previous_approval_status TEXT NOT NULL
    CHECK (previous_approval_status IN ('pending', 'approved', 'rejected')),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT staff_branch_assignment_different_branches
    CHECK (from_shop_id <> to_shop_id)
);

CREATE INDEX IF NOT EXISTS idx_staff_branch_assignment_history_business_time
  ON staff_branch_assignment_history (business_id, moved_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_branch_assignment_history_user_time
  ON staff_branch_assignment_history (user_id, moved_at DESC);

COMMIT;
