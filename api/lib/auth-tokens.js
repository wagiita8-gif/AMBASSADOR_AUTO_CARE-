"use strict";
const crypto = require("crypto");
function createAuthToken() { return crypto.randomBytes(32).toString("hex"); }
function hashAuthToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) throw new TypeError("Invalid authentication token.");
  return crypto.createHash("sha256").update(token.toLowerCase()).digest("hex");
}
module.exports = { createAuthToken, hashAuthToken };
