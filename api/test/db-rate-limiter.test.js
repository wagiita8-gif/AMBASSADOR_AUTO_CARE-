"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDbRateLimiter } = require("../lib/db-rate-limiter");

const secret = "test-secret-that-is-at-least-thirty-two-characters";

function response() {
  return {
    statusCode: 200,
    headers: {},
    payload: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.payload = value; return this; }
  };
}

function request(email = "shop@example.com") {
  return { body: { email }, ip: "203.0.113.10" };
}

test("allows requests below the shared database-backed limit", async () => {
  const calls = [];
  const middleware = createDbRateLimiter({
    pool: { query: async (...args) => { calls.push(args); return { rows: [{ request_count: 2, retry_after_seconds: 30 }] }; } },
    secret, scope: "login-ip", maxRequests: 5, windowMs: 60000,
    key: req => req.ip
  });
  const res = response();
  let continued = false;
  await middleware(request(), res, () => { continued = true; });
  assert.equal(continued, true);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0][1][1], /^[a-f0-9]{64}$/);
  assert.equal(calls[0][1][0], "login-ip");
});

test("blocks requests above the limit and returns Retry-After", async () => {
  const middleware = createDbRateLimiter({
    pool: { query: async () => ({ rows: [{ request_count: 6, retry_after_seconds: 42 }] }) },
    secret, scope: "login-ip", maxRequests: 5, windowMs: 60000,
    key: req => req.ip
  });
  const res = response();
  let continued = false;
  await middleware(request(), res, () => { continued = true; });
  assert.equal(continued, false);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "42");
});

test("fails closed when the shared database store is unavailable", async () => {
  const middleware = createDbRateLimiter({
    pool: { query: async () => { throw new Error("database offline"); } },
    secret, scope: "register-ip", maxRequests: 5, windowMs: 3600000,
    key: req => req.ip
  });
  const res = response();
  let continued = false;
  await middleware(request(), res, () => { continued = true; });
  assert.equal(continued, false);
  assert.equal(res.statusCode, 503);
});

test("rejects unsafe limiter configuration", () => {
  assert.throws(() => createDbRateLimiter({
    pool: { query: async () => ({ rows: [] }) },
    secret: "short", scope: "login", maxRequests: 5, windowMs: 60000,
    key: req => req.ip
  }), TypeError);
});
