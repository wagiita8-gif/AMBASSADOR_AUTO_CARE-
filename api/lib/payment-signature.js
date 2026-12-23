"use strict";
const crypto = require("crypto");

function signPaymentPayload(payload, secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new TypeError("Webhook secret must contain at least 32 characters.");
  return crypto.createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex");
}

function verifyPaymentSignature(payload, secret, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(signPaymentPayload(payload, secret), "hex");
  const supplied = Buffer.from(signature, "hex");
  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}

module.exports = { signPaymentPayload, verifyPaymentSignature };
