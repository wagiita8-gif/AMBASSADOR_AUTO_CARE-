"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAuthToken, hashAuthToken } = require("../lib/auth-tokens");
test("creates unique cryptographically random 256-bit hex tokens", () => {
  const a = createAuthToken(), b = createAuthToken();
  assert.match(a, /^[a-f0-9]{64}$/); assert.match(b, /^[a-f0-9]{64}$/); assert.notEqual(a,b);
});
test("hashes tokens consistently without storing raw values", () => {
  const token = createAuthToken(), digest = hashAuthToken(token);
  assert.match(digest, /^[a-f0-9]{64}$/); assert.equal(hashAuthToken(token),digest); assert.notEqual(digest,token);
});
test("rejects malformed tokens", () => assert.throws(() => hashAuthToken("invalid"), TypeError));
