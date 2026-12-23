"use strict";

const express = require("express");
const crypto = require("crypto");
const { calculateBranchSubscription } = require("../lib/subscription-pricing");
const { verifyPaymentSignature } = require("../lib/payment-signature");

module.exports = function createBillingRouter({ pool, authenticateToken }) {
  const router = express.Router();

  async function businessRole(businessId, userId) {
    const result = await pool.query(
      "SELECT role FROM business_users WHERE business_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1",
      [businessId, userId]
    );
    return result.rows[0]?.role || null;
  }

  router.get("/businesses/:businessId/billing", authenticateToken, async (req, res) => {
    try {
      const role = await businessRole(req.params.businessId, req.user.userId);
      if (!role || !["owner", "manager"].includes(role)) return res.status(403).json({ error: "Only this business's owner or manager can view billing." });
      const business = await pool.query(
        "SELECT b.id,b.name,b.billing_status,b.billing_exempt,b.trial_ends_at,b.paid_through_at,b.monthly_price_kes,b.additional_branch_discount_kes,b.branch_discount_after_count,(SELECT COUNT(*)::integer FROM shops s WHERE s.business_id=b.id AND s.archived_at IS NULL) AS active_branch_count FROM businesses b WHERE b.id=$1 AND b.status='active'",
        [req.params.businessId]
      );
      if (!business.rows.length) return res.status(404).json({ error: "Business not found." });
      const row = business.rows[0];
      const pricing = calculateBranchSubscription({
        activeBranchCount: Number(row.active_branch_count || 0),
        billingExempt: Boolean(row.billing_exempt),
        monthlyPriceKes: Number(row.monthly_price_kes || 50),
        discountAfterCount: Number(row.branch_discount_after_count || 3),
        discountKes: Number(row.additional_branch_discount_kes || 0)
      });
      const invoices = await pool.query(
        "SELECT id,invoice_reference,period_start,period_end,active_branch_count,amount_kes,currency,status,provider,provider_reference,paid_at,created_at FROM business_subscription_invoices WHERE business_id=$1 ORDER BY created_at DESC LIMIT 24",
        [req.params.businessId]
      );
      return res.json({
        billing: {
          status: row.billing_status,
          exempt: Boolean(row.billing_exempt),
          trialEndsAt: row.trial_ends_at,
          paidThroughAt: row.paid_through_at,
          pricing,
          invoices: invoices.rows
        }
      });
    } catch (error) {
      console.error("Billing summary failed:", error.message);
      return res.status(500).json({ error: "Unable to load billing details." });
    }
  });

  router.post("/businesses/:businessId/billing/invoices", authenticateToken, async (req, res) => {
    try {
      const role = await businessRole(req.params.businessId, req.user.userId);
      if (role !== "owner") return res.status(403).json({ error: "Only the business owner can create a subscription invoice." });
      const result = await pool.query(
        "SELECT b.id,b.billing_exempt,b.trial_ends_at,b.paid_through_at,b.monthly_price_kes,b.additional_branch_discount_kes,b.branch_discount_after_count,(SELECT COUNT(*)::integer FROM shops s WHERE s.business_id=b.id AND s.archived_at IS NULL) AS active_branch_count, GREATEST(CURRENT_DATE,COALESCE(b.trial_ends_at::date,CURRENT_DATE),COALESCE(b.paid_through_at::date,CURRENT_DATE)) AS period_start FROM businesses b WHERE b.id=$1 AND b.status='active'",
        [req.params.businessId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Business not found." });
      const row = result.rows[0];
      if (row.billing_exempt) return res.status(200).json({ exempt: true, message: "This business is permanently exempt from subscription charges." });
      const pricing = calculateBranchSubscription({
        activeBranchCount: Number(row.active_branch_count || 0),
        billingExempt: false,
        monthlyPriceKes: Number(row.monthly_price_kes || 50),
        discountAfterCount: Number(row.branch_discount_after_count || 3),
        discountKes: Number(row.additional_branch_discount_kes || 0)
      });
      const invoiceReference = "POS-" + crypto.randomBytes(8).toString("hex").toUpperCase();
      const created = await pool.query(
        "INSERT INTO business_subscription_invoices (business_id,invoice_reference,period_start,period_end,active_branch_count,amount_kes,created_by) VALUES ($1,$2,$3::date,($3::date + INTERVAL '1 month')::date,$4,$5,$6) ON CONFLICT (business_id,period_start,period_end) DO NOTHING RETURNING id,invoice_reference,period_start,period_end,active_branch_count,amount_kes,currency,status,created_at",
        [req.params.businessId, invoiceReference, row.period_start, Number(row.active_branch_count || 0), pricing.estimatedMonthlyTotalKes, req.user.userId]
      );
      let invoice = created.rows[0];
      if (!invoice) {
        const existing = await pool.query(
          "SELECT id,invoice_reference,period_start,period_end,active_branch_count,amount_kes,currency,status,created_at FROM business_subscription_invoices WHERE business_id=$1 AND period_start=$2::date AND period_end=($2::date + INTERVAL '1 month')::date",
          [req.params.businessId, row.period_start]
        );
        invoice = existing.rows[0];
      }
      if (!invoice) return res.status(500).json({ error: "Could not create or retrieve the subscription invoice." });
      return res.status(201).json({
        invoice,
        pricing,
        paymentStatus: "Payment provider is not connected. This invoice records the amount due but does not collect money.",
        instructions: process.env.PAYMENT_INSTRUCTIONS_TEXT || null
      });
    } catch (error) {
      console.error("Subscription invoice creation failed:", error.message);
      return res.status(500).json({ error: "Unable to create a subscription invoice." });
    }
  });

  // Payment providers must translate their verified callback into this normalized
  // payload and HMAC-sign its exact JSON representation with PAYMENT_WEBHOOK_SECRET.
  router.post("/billing/webhook", async (req, res) => {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET || "";
    const signature = req.get("x-pos-payment-signature");
    if (!secret || secret.length < 32 || !verifyPaymentSignature(req.body || {}, secret, signature)) {
      return res.status(401).json({ error: "Invalid payment webhook signature." });
    }
    const body = req.body || {};
    const provider = typeof body.provider === "string" ? body.provider.trim().slice(0, 40) : "";
    const eventId = typeof body.eventId === "string" ? body.eventId.trim().slice(0, 128) : "";
    const invoiceReference = typeof body.invoiceReference === "string" ? body.invoiceReference.trim().slice(0, 100) : "";
    const providerReference = typeof body.providerReference === "string" ? body.providerReference.trim().slice(0, 128) : "";
    const amountKes = Number(body.amountKes);
    if (!provider || !eventId || !invoiceReference || !providerReference ||
        !Number.isSafeInteger(amountKes) || amountKes < 0 || body.currency !== "KES" || body.status !== "paid") {
      return res.status(400).json({ error: "Invalid normalized payment event." });
    }
    const payloadHash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const invoiceResult = await client.query(
        "SELECT id,business_id,amount_kes,currency,period_end,status FROM business_subscription_invoices WHERE invoice_reference=$1 FOR UPDATE",
        [invoiceReference]
      );
      if (!invoiceResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Invoice not found." });
      }
      const invoice = invoiceResult.rows[0];
      if (Number(invoice.amount_kes) !== amountKes || invoice.currency !== "KES") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Payment amount does not match the invoice." });
      }
      const event = await client.query(
        "INSERT INTO business_payment_events (provider,provider_event_id,invoice_id,payload_hash,amount_kes,currency,event_status) VALUES ($1,$2,$3,$4,$5,'KES','paid') ON CONFLICT (provider,provider_event_id) DO NOTHING RETURNING id",
        [provider,eventId,invoice.id,payloadHash,amountKes]
      );
      if (!event.rows.length) {
        const prior = await client.query("SELECT payload_hash FROM business_payment_events WHERE provider=$1 AND provider_event_id=$2", [provider,eventId]);
        if (!prior.rows.length || prior.rows[0].payload_hash !== payloadHash) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Payment event identifier was reused with different content." });
        }
        await client.query("COMMIT");
        return res.json({ received: true, duplicate: true });
      }
      if (!["pending", "paid"].includes(invoice.status)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This invoice is no longer payable." });
      }
      if (invoice.status !== "paid") {
        await client.query(
          "UPDATE business_subscription_invoices SET status='paid',provider=$1,provider_reference=$2,paid_at=NOW(),updated_at=NOW() WHERE id=$3",
          [provider,providerReference,invoice.id]
        );
        await client.query(
          "UPDATE businesses SET billing_status='active',billing_enforcement_enabled=TRUE,paid_through_at=GREATEST(COALESCE(paid_through_at,$2::date),$2::date) WHERE id=$1",
          [invoice.business_id,invoice.period_end]
        );
      }
      await client.query("COMMIT");
      return res.json({ received: true });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      console.error("Payment webhook processing failed:", error.message);
      return res.status(500).json({ error: "Payment event could not be processed." });
    } finally { if (client) client.release(); }
  });

  return router;
};
