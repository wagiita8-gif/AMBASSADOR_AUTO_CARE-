"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { Pool } = require("pg");
const { createDbRateLimiter } = require("../lib/db-rate-limiter");

const enabled = Boolean(process.env.DATABASE_URL);
const secret = "integration-secret-that-is-at-least-thirty-two-characters-long";

function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.payload = value; return this; }
  };
}

async function invoke(middleware, req) {
  const res = makeResponse();
  let continued = false;
  await middleware(req, res, () => { continued = true; });
  return { res, continued };
}

test("PostgreSQL limiter atomically counts concurrent attempts and resets expired windows", { skip: !enabled }, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const scope = "integration-" + crypto.randomBytes(8).toString("hex");
  const ip = "198.51.100.24";
  const keyHash = crypto.createHmac("sha256", secret)
    .update(scope + ":" + ip)
    .digest("hex");

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_rate_limits (
        scope TEXT NOT NULL,
        key_hash CHAR(64) NOT NULL,
        window_started_at TIMESTAMPTZ NOT NULL,
        request_count INTEGER NOT NULL CHECK (request_count > 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (scope, key_hash)
      )
    `);

    const middleware = createDbRateLimiter({
      pool, secret, scope, maxRequests: 3, windowMs: 60000,
      key: req => req.ip
    });

    const attempts = await Promise.all(
      Array.from({ length: 10 }, () => invoke(middleware, { ip }))
    );
    assert.equal(attempts.filter(x => x.continued).length, 3);
    assert.equal(attempts.filter(x => x.res.statusCode === 429).length, 7);

    const stored = await pool.query(
      "SELECT request_count FROM api_rate_limits WHERE scope = $1 AND key_hash = $2",
      [scope, keyHash]
    );
    assert.equal(Number(stored.rows[0].request_count), 10);

    await pool.query(
      "UPDATE api_rate_limits SET window_started_at = NOW() - INTERVAL '2 minutes' WHERE scope = $1 AND key_hash = $2",
      [scope, keyHash]
    );
    const afterExpiry = await invoke(middleware, { ip });
    assert.equal(afterExpiry.continued, true);
    assert.equal(afterExpiry.res.statusCode, 200);

    const reset = await pool.query(
      "SELECT request_count FROM api_rate_limits WHERE scope = $1 AND key_hash = $2",
      [scope, keyHash]
    );
    assert.equal(Number(reset.rows[0].request_count), 1);
  } finally {
    await pool.query("DELETE FROM api_rate_limits WHERE scope = $1", [scope]).catch(() => {});
    await pool.end();
  }
});
