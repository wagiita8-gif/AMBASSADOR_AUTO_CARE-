CREATE TABLE users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL
);
CREATE TABLE shops (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE shop_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id),
  user_id UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id,user_id)
);
INSERT INTO users (id,email,password_hash)
VALUES ('11111111-1111-4111-8111-111111111111','owner@example.test','test-hash');
INSERT INTO shops (id,name)
VALUES ('fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824','Ambassadors Auto Care');
INSERT INTO shop_users (shop_id,user_id,role)
VALUES ('fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824','11111111-1111-4111-8111-111111111111','owner');
