"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { Pool } = require("pg");
const { reassignStaff, StaffReassignmentError } = require("../lib/staff-reassignment-service");

const enabled = Boolean(process.env.DATABASE_URL);

test("PostgreSQL staff reassignment integration", { skip: !enabled }, async t => {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  const schema = "staff_reassign_" + randomBytes(6).toString("hex");
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema}`
  });

  const business = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const owner = "11111111-1111-4111-8111-111111111111";
  const manager = "22222222-2222-4222-8222-222222222222";
  const staffA = "33333333-3333-4333-8333-333333333333";
  const staffB = "44444444-4444-4444-8444-444444444444";
  const requester = "55555555-5555-4555-8555-555555555555";
  const branchA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const branchB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
  const branchC = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";

  try {
    await pool.query(`
      CREATE TABLE businesses (id UUID PRIMARY KEY);
      CREATE TABLE users (id UUID PRIMARY KEY, email TEXT NOT NULL);
      CREATE TABLE shops (
        id UUID PRIMARY KEY,
        business_id UUID NOT NULL REFERENCES businesses(id),
        name TEXT NOT NULL,
        archived_at TIMESTAMPTZ
      );
      CREATE TABLE business_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id UUID NOT NULL REFERENCES businesses(id),
        user_id UUID NOT NULL REFERENCES users(id),
        role TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        UNIQUE (business_id, user_id)
      );
      CREATE TABLE shop_users (
        shop_id UUID NOT NULL REFERENCES shops(id),
        user_id UUID NOT NULL REFERENCES users(id),
        role TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (shop_id, user_id)
      );
      CREATE TABLE staff_account_approvals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id UUID NOT NULL REFERENCES shops(id),
        user_id UUID NOT NULL REFERENCES users(id),
        business_id UUID REFERENCES businesses(id),
        requested_by UUID NOT NULL REFERENCES users(id),
        status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
        reviewed_by UUID REFERENCES users(id),
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (shop_id, user_id),
        CHECK (
          (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
          (status IN ('approved','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
        )
      );
    `);

    const migration = fs.readFileSync(
      path.join(__dirname, "..", "migrations", "004_staff_branch_assignment_history.sql"),
      "utf8"
    );
    await pool.query(migration);

    const reset = async () => {
      await pool.query("TRUNCATE staff_branch_assignment_history, staff_account_approvals, shop_users, business_users, shops, users, businesses CASCADE");
      await pool.query("INSERT INTO businesses (id) VALUES ($1)", [business]);
      await pool.query(
        "INSERT INTO users (id,email) VALUES ($1,'owner@test.local'),($2,'manager@test.local'),($3,'a@test.local'),($4,'b@test.local'),($5,'requester@test.local')",
        [owner, manager, staffA, staffB, requester]
      );
      await pool.query(
        "INSERT INTO shops (id,business_id,name) VALUES ($1,$3,'A'),($2,$3,'B'),($4,$3,'C')",
        [branchA, branchB, business, branchC]
      );
      await pool.query(
        "INSERT INTO business_users (business_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'manager')",
        [business, owner, manager]
      );
    };

    const addStaff = async (userId, shopId, status) => {
      const reviewed = status === "pending" ? null : owner;
      const reviewedAt = status === "pending" ? null : new Date("2026-01-01T00:00:00Z");
      await pool.query(
        "INSERT INTO shop_users (shop_id,user_id,role) VALUES ($1,$2,'staff')",
        [shopId, userId]
      );
      await pool.query(
        `INSERT INTO staff_account_approvals
          (shop_id,user_id,business_id,requested_by,status,reviewed_by,reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [shopId, userId, business, requester, status, reviewed, reviewedAt]
      );
    };

    await t.test("default move revokes source access and preserves pending status", async () => {
      await reset();
      await addStaff(staffA, branchA, "pending");
      await reassignStaff({
        pool, businessId: business, actorUserId: owner,
        assignments: [{ userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false }]
      });
      const memberships = await pool.query("SELECT shop_id FROM shop_users WHERE user_id=$1", [staffA]);
      assert.deepEqual(memberships.rows.map(x => x.shop_id), [branchB]);
      const approval = await pool.query("SELECT status,reviewed_by,reviewed_at FROM staff_account_approvals WHERE user_id=$1", [staffA]);
      assert.equal(approval.rows[0].status, "pending");
      assert.equal(approval.rows[0].reviewed_by, null);
      assert.equal(approval.rows[0].reviewed_at, null);
    });

    await t.test("explicit keep-source access creates a second assignment and preserves review metadata", async () => {
      await reset();
      await addStaff(staffA, branchA, "approved");
      await reassignStaff({
        pool, businessId: business, actorUserId: owner,
        assignments: [{ userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: true }]
      });
      const memberships = await pool.query("SELECT shop_id FROM shop_users WHERE user_id=$1 ORDER BY shop_id", [staffA]);
      assert.equal(memberships.rows.length, 2);
      const approvals = await pool.query("SELECT shop_id,status,reviewed_by,reviewed_at FROM staff_account_approvals WHERE user_id=$1", [staffA]);
      assert.equal(approvals.rows.length, 2);
      assert.ok(approvals.rows.every(row => row.status === "approved" && row.reviewed_by === owner && row.reviewed_at));
      const history = await pool.query("SELECT keep_source_access FROM staff_branch_assignment_history WHERE user_id=$1", [staffA]);
      assert.equal(history.rows[0].keep_source_access, true);
    });

    await t.test("manager is denied and nothing changes", async () => {
      await reset();
      await addStaff(staffA, branchA, "approved");
      await assert.rejects(
        reassignStaff({
          pool, businessId: business, actorUserId: manager,
          assignments: [{ userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false }]
        }),
        error => error instanceof StaffReassignmentError && error.status === 403
      );
      const row = await pool.query("SELECT shop_id FROM shop_users WHERE user_id=$1", [staffA]);
      assert.equal(row.rows[0].shop_id, branchA);
    });

    await t.test("two-person swap commits both staff assignments", async () => {
      await reset();
      await addStaff(staffA, branchA, "pending");
      await addStaff(staffB, branchB, "approved");
      await reassignStaff({
        pool, businessId: business, actorUserId: owner,
        assignments: [
          { userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false },
          { userId: staffB, fromShopId: branchB, toShopId: branchA, keepSourceAccess: false }
        ]
      });
      const rows = await pool.query("SELECT user_id,shop_id FROM shop_users ORDER BY user_id");
      assert.deepEqual(rows.rows, [
        { user_id: staffA, shop_id: branchB },
        { user_id: staffB, shop_id: branchA }
      ]);
    });

    await t.test("failure during second half of swap rolls back the first half", async () => {
      await reset();
      await addStaff(staffA, branchA, "approved");
      await addStaff(staffB, branchB, "approved");
      await pool.query(`
        CREATE FUNCTION reject_second_history() RETURNS trigger AS $$
        BEGIN
          IF NEW.user_id = '${staffB}'::uuid THEN
            RAISE EXCEPTION 'intentional integration-test failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER reject_second_history_trigger
        BEFORE INSERT ON staff_branch_assignment_history
        FOR EACH ROW EXECUTE FUNCTION reject_second_history();
      `);
      await assert.rejects(
        reassignStaff({
          pool, businessId: business, actorUserId: owner,
          assignments: [
            { userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false },
            { userId: staffB, fromShopId: branchB, toShopId: branchA, keepSourceAccess: false }
          ]
        }),
        error => error instanceof StaffReassignmentError && error.status === 500
      );
      await pool.query("DROP TRIGGER reject_second_history_trigger ON staff_branch_assignment_history");
      await pool.query("DROP FUNCTION reject_second_history()");
      const rows = await pool.query("SELECT user_id,shop_id FROM shop_users ORDER BY user_id");
      assert.deepEqual(rows.rows, [
        { user_id: staffA, shop_id: branchA },
        { user_id: staffB, shop_id: branchB }
      ]);
    });

    await t.test("archived or cross-business destination is rejected", async () => {
      await reset();
      await addStaff(staffA, branchA, "approved");
      await pool.query("UPDATE shops SET archived_at=NOW() WHERE id=$1", [branchB]);
      await assert.rejects(
        reassignStaff({
          pool, businessId: business, actorUserId: owner,
          assignments: [{ userId: staffA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false }]
        }),
        error => error instanceof StaffReassignmentError && error.status === 400
      );
      const row = await pool.query("SELECT shop_id FROM shop_users WHERE user_id=$1", [staffA]);
      assert.equal(row.rows[0].shop_id, branchA);
    });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
