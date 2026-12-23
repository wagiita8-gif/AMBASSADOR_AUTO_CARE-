"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { signPaymentPayload, verifyPaymentSignature } = require("../lib/payment-signature");
const secret = "a-long-test-webhook-secret-with-at-least-32-characters";
test("signs and verifies canonical payment payloads", () => {
 const payload={eventId:"evt_1",invoiceReference:"POS-ABC",amountKes:190,currency:"KES",status:"paid"};
 const signature=signPaymentPayload(payload,secret);
 assert.match(signature,/^[a-f0-9]{64}$/);
 assert.equal(verifyPaymentSignature(payload,secret,signature),true);
});
test("rejects modified payloads and invalid signatures", () => {
 const payload={eventId:"evt_1",amountKes:190};
 const signature=signPaymentPayload(payload,secret);
 assert.equal(verifyPaymentSignature({...payload,amountKes:1},secret,signature),false);
 assert.equal(verifyPaymentSignature(payload,secret,"bad"),false);
});
test("requires a strong webhook secret", () => assert.throws(()=>signPaymentPayload({}, "short"),TypeError));
