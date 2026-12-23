-- Phase 1: introduce business accounts without rewriting existing shop data.
-- Run once against a verified backup. This migration intentionally does not
-- delete, rename, or rewrite any existing shop-scoped transaction records.

BEGIN;

-- Fail safely if the live schema differs from the assumptions in this
-- migration. No implicit type conversions or destructive alterations.
DO $preflight$
DECLARE
  v_users_id_type TEXT;
  v_shops_id_type TEXT;
  v_shop_users_user_id_type TEXT;
  v_shop_users_shop_id_type TEXT;
BEGIN
  SELECT data_type INTO v_users_id_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'users'
     AND column_name = 'id';

  SELECT data_type INTO v_shops_id_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'shops'
     AND column_name = 'id';

  SELECT data_type INTO v_shop_users_user_id_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'shop_users'
     AND column_name = 'user_id';

  SELECT data_type INTO v_shop_users_shop_id_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'shop_users'
     AND column_name = 'shop_id';

  IF v_users_id_type IS DISTINCT FROM 'uuid'
     OR v_shops_id_type IS DISTINCT FROM 'uuid'
     OR v_shop_users_user_id_type IS DISTINCT FROM 'uuid'
     OR v_shop_users_shop_id_type IS DISTINCT FROM 'uuid' THEN
    RAISE EXCEPTION
      'Schema preflight failed: expected users.id, shops.id, shop_users.user_id and shop_users.shop_id to be UUID columns. No migration applied.';
  END IF;
END $preflight$;

CREATE TABLE IF NOT EXISTS businesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'closed')),
  logo_url TEXT,
  brand_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  contact_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  location_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  feature_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS business_id UUID;

CREATE INDEX IF NOT EXISTS idx_shops_business_id
  ON shops (business_id);

DO $seed$
DECLARE
  v_shop_id UUID := 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824';
  v_shop_name TEXT;
  v_slug TEXT;
  v_business_id UUID;
  v_owner_count INTEGER;
BEGIN
  SELECT name
    INTO v_shop_name
    FROM shops
   WHERE id = v_shop_id
   FOR UPDATE;

  IF v_shop_name IS NULL THEN
    RAISE EXCEPTION
      'Ambassadors seed shop % was not found. No business backfill was performed.',
      v_shop_id;
  END IF;

  v_slug := trim(both '-' FROM
    regexp_replace(lower(trim(v_shop_name)), '[^a-z0-9]+', '-', 'g')
  );

  IF v_slug = '' THEN
    v_slug := 'auto-care-business';
  END IF;

  -- Reuse an existing business assignment if this shop was already migrated.
  SELECT business_id
    INTO v_business_id
    FROM shops
   WHERE id = v_shop_id;

  IF v_business_id IS NULL THEN
    INSERT INTO businesses (name, slug)
    VALUES (
      v_shop_name,
      v_slug || '-' || left(replace(v_shop_id::text, '-', ''), 8)
    )
    RETURNING id INTO v_business_id;

    UPDATE shops
       SET business_id = v_business_id
     WHERE id = v_shop_id
       AND business_id IS NULL;
  END IF;

  SELECT COUNT(*)
    INTO v_owner_count
    FROM shop_users
   WHERE shop_id = v_shop_id
     AND role = 'owner';

  IF v_owner_count = 0 THEN
    RAISE EXCEPTION
      'No existing owner membership found for shop %. Resolve ownership before applying this migration.',
      v_shop_id;
  END IF;
END $seed$;

DO $fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'shops_business_id_fkey'
       AND conrelid = 'shops'::regclass
  ) THEN
    ALTER TABLE shops
      ADD CONSTRAINT shops_business_id_fkey
      FOREIGN KEY (business_id)
      REFERENCES businesses(id)
      ON DELETE RESTRICT;
  END IF;
END $fk$;

CREATE TABLE IF NOT EXISTS business_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_business_users_user_id
  ON business_users (user_id);

-- Bring across the existing Ambassadors owner and manager memberships.
-- The original shop_users rows remain intact for backwards compatibility.
INSERT INTO business_users (business_id, user_id, role)
SELECT s.business_id, su.user_id, su.role
  FROM shops s
  JOIN shop_users su ON su.shop_id = s.id
 WHERE s.id = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824'
   AND su.role IN ('owner', 'manager')
ON CONFLICT (business_id, user_id)
DO UPDATE SET
  role = EXCLUDED.role,
  status = 'active',
  updated_at = NOW();

-- The migration intentionally leaves business_id nullable until every
-- pre-existing shop has been reviewed and assigned to the correct business.
-- Do not make it NOT NULL or cascade-delete historical shop records here.

COMMIT;
