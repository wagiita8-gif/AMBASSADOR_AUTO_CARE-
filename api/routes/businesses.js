const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { calculateBranchSubscription } = require("../lib/subscription-pricing");
const { createAuthToken, hashAuthToken } = require("../lib/auth-tokens");
const { createAuthMailer } = require("../lib/auth-mailer");

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

module.exports = function createBusinessRouter({ pool, authenticateToken, createToken, registerIpLimit, registerAccountLimit, authActionIpLimit, authActionAccountLimit }) {
  const router = express.Router();
  const mailer = createAuthMailer();

  async function issueEmailToken(db, userId, purpose) {
    const rawToken = createAuthToken();
    await db.query("UPDATE auth_email_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);
    await db.query("INSERT INTO auth_email_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, $3, NOW() + $4::interval)", [
      userId, hashAuthToken(rawToken), purpose, purpose === "verify_email" ? "24 hours" : "30 minutes"
    ]);
    return rawToken;
  }

  async function deliverAuthEmail(email, token, purpose) {
    const url = new URL(mailer.publicAppUrl());
    url.hash = new URLSearchParams({ [purpose === "verify_email" ? "verifyToken" : "resetToken"]: token }).toString();
    const verify = purpose === "verify_email";
    const action = verify ? "Verify your Auto Care POS account" : "Reset your Auto Care POS password";
    const expiry = verify ? "24 hours" : "30 minutes";
    await mailer.send({
      to: email, subject: action,
      text: action + ": " + url.toString() + "\nThis link expires in " + expiry + ". If you did not request this, ignore this email."
    });
  }

  router.post("/register", registerIpLimit, registerAccountLimit, async (req, res) => {
    let client;
    let transactionStarted = false;
    try {
      const businessName = typeof req.body.businessName === "string" ? req.body.businessName.trim() : "";
      const branchName = typeof req.body.branchName === "string" ? req.body.branchName.trim() : "";
      const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = typeof req.body.password === "string" ? req.body.password : "";

      if (businessName.length < 2 || businessName.length > 160 ||
          branchName.length < 2 || branchName.length > 120 ||
          !isValidEmail(email) || email.length > 255 ||
          password.length < 12 || Buffer.byteLength(password, "utf8") > 72) {
        return res.status(400).json({
          error: "Enter a business name, first branch name, valid email and password of at least 12 characters."
        });
      }
      if (!process.env.JWT_SECRET) {
        return res.status(500).json({ error: "Registration is temporarily unavailable." });
      }

      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;

      const existingUser = await client.query(
        "SELECT id FROM users WHERE email = $1 LIMIT 1",
        [email]
      );
      if (existingUser.rows.length) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(409).json({
          error: "An account with this email already exists. Sign in instead."
        });
      }

      const baseSlug = businessName.toLowerCase().normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
        .slice(0, 48) || "auto-care-business";
      const slug = baseSlug + "-" + crypto.randomBytes(4).toString("hex");

      const businessResult = await client.query(
        "INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id, name, slug",
        [businessName, slug]
      );
      const business = businessResult.rows[0];

      const passwordHash = await bcrypt.hash(password, 12);
      const userResult = await client.query(
        "INSERT INTO users (email, password_hash, email_verified_at) VALUES ($1, $2, NULL) RETURNING id, email",
        [email, passwordHash]
      );
      const user = userResult.rows[0];

      const shopResult = await client.query(
        "INSERT INTO shops (name, business_id) VALUES ($1, $2) RETURNING id, name",
        [branchName, business.id]
      );
      const shop = shopResult.rows[0];

      await client.query(
        "INSERT INTO business_users (business_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')",
        [business.id, user.id]
      );

      await client.query(
        "INSERT INTO shop_users (shop_id, user_id, role) VALUES ($1, $2, 'owner')",
        [shop.id, user.id]
      );

      const verificationToken = await issueEmailToken(client, user.id, "verify_email");
      await client.query("COMMIT");
      transactionStarted = false;

      try {
        await deliverAuthEmail(email, verificationToken, "verify_email");
      } catch (mailError) {
        console.error("Verification email delivery failed:", mailError.message);
      }

      return res.status(202).json({
        message: "Business account created. Check your email for a verification link before signing in.",
        verificationRequired: true
      });
    } catch (error) {
      console.error("Business registration failed:", error.message, error.code);
      if (client && transactionStarted) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) {
          console.error("Registration rollback failed:", rollbackError.message);
        }
      }
      if (error.code === "23505") {
        return res.status(409).json({ error: "An account with this email already exists." });
      }
      return res.status(500).json({
        error: "Unable to create the business account. Please try again."
      });
    } finally {
      if (client) client.release();
    }
  });



  router.post("/verify-email", authActionIpLimit, async (req, res) => {
    const token = req.body?.token;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) return res.status(400).json({ error: "A valid verification token is required." });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const claimed = await client.query("UPDATE auth_email_tokens SET used_at = NOW() WHERE token_hash = $1 AND purpose = 'verify_email' AND used_at IS NULL AND expires_at > NOW() RETURNING user_id", [hashAuthToken(token)]);
      if (!claimed.rows.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "This verification link is invalid or has expired. Request a new one." });
      }
      const userId = claimed.rows[0].user_id;
      await client.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1", [userId]);
      await client.query("UPDATE auth_email_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'verify_email' AND used_at IS NULL", [userId]);
      await client.query("COMMIT");
      return res.json({ message: "Email verified. You can now sign in." });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      console.error("Email verification failed:", error.message);
      return res.status(500).json({ error: "Unable to verify email right now." });
    } finally { if (client) client.release(); }
  });

  router.post("/resend-verification", authActionIpLimit, authActionAccountLimit, async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const generic = { message: "If the account needs verification, an email will be sent." };
    if (!isValidEmail(email)) return res.status(202).json(generic);
    try {
      const found = await pool.query("SELECT id, email_verified_at FROM users WHERE email = $1", [email]);
      if (found.rows.length && !found.rows[0].email_verified_at) {
        const token = await issueEmailToken(pool, found.rows[0].id, "verify_email");
        try { await deliverAuthEmail(email, token, "verify_email"); }
        catch (mailError) { console.error("Verification resend failed:", mailError.message); }
      }
      return res.status(202).json(generic);
    } catch (error) {
      console.error("Verification resend failed:", error.message);
      return res.status(503).json({ error: "Email service is temporarily unavailable." });
    }
  });

  router.post("/forgot-password", authActionIpLimit, authActionAccountLimit, async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const generic = { message: "If an account exists, password reset instructions will be sent." };
    if (!isValidEmail(email)) return res.status(202).json(generic);
    try {
      const found = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
      if (found.rows.length) {
        const token = await issueEmailToken(pool, found.rows[0].id, "password_reset");
        try { await deliverAuthEmail(email, token, "password_reset"); }
        catch (mailError) { console.error("Password reset email delivery failed:", mailError.message); }
      }
      return res.status(202).json(generic);
    } catch (error) {
      console.error("Password reset request failed:", error.message);
      return res.status(503).json({ error: "Password reset is temporarily unavailable." });
    }
  });

  router.post("/reset-password", authActionIpLimit, async (req, res) => {
    const token = req.body?.token;
    const password = req.body?.password;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token) || typeof password !== "string" ||
        password.length < 12 || Buffer.byteLength(password, "utf8") > 72) {
      return res.status(400).json({ error: "Use a valid reset link and a password between 12 and 72 UTF-8 bytes." });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const found = await client.query("SELECT user_id FROM auth_email_tokens WHERE token_hash = $1 AND purpose = 'password_reset' AND used_at IS NULL AND expires_at > NOW() FOR UPDATE", [hashAuthToken(token)]);
      if (!found.rows.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "This password reset link is invalid or has expired. Request another." });
      }
      const userId = found.rows[0].user_id;
      const passwordHash = await bcrypt.hash(password, 12);
      await client.query("UPDATE users SET password_hash = $1, auth_token_version = auth_token_version + 1 WHERE id = $2", [passwordHash, userId]);
      await client.query("UPDATE auth_email_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'password_reset' AND used_at IS NULL", [userId]);
      await client.query("COMMIT");
      return res.json({ message: "Password updated. Sign in with your new password." });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      console.error("Password reset failed:", error.message);
      return res.status(500).json({ error: "Unable to reset password right now." });
    } finally { if (client) client.release(); }
  });

  async function getBusinessRole(businessId, userId) {
    const result = await pool.query(
      `SELECT bu.role FROM business_users bu
       INNER JOIN businesses b ON b.id = bu.business_id AND b.status = 'active'
       WHERE bu.business_id = $1 AND bu.user_id = $2 AND bu.status = 'active' LIMIT 1`,
      [businessId, userId]
    );
    return result.rows[0]?.role || null;
  }
  function createSecureCode() { return crypto.randomBytes(20).toString("hex").toUpperCase(); }
  function hashSecureCode(value) { return crypto.createHash("sha256").update(value.trim()).digest("hex"); }
  async function requireBusinessManager(req, res) {
    const role = await getBusinessRole(req.params.businessId, req.user.userId);
    if (!role || !["owner", "manager"].includes(role)) {
      res.status(403).json({ error: "Only this business's owner or manager can manage branches." });
      return false;
    }
    return true;
  }

  router.get("/businesses/:businessId/invitations", authenticateToken, async (req, res) => {
    try {
      if (!await requireBusinessManager(req, res)) return;
      const result = await pool.query(
        `SELECT id, status, created_at, redeemed_at, cancelled_at
         FROM business_branch_invitations WHERE business_id = $1
         ORDER BY created_at DESC LIMIT 50`,
        [req.params.businessId]
      );
      return res.json({ invitations: result.rows });
    } catch (error) {
      console.error("List branch invitations failed:", error.message);
      return res.status(500).json({ error: "Unable to load branch invitations." });
    }
  });

  router.post("/businesses/:businessId/invitations", authenticateToken, async (req, res) => {
    try {
      if (!await requireBusinessManager(req, res)) return;
      const invitationCode = createSecureCode();
      const cancellationCode = createSecureCode();
      const result = await pool.query(
        `INSERT INTO business_branch_invitations
          (business_id, created_by, invitation_code_hash, cancellation_code_hash)
         VALUES ($1, $2, $3, $4) RETURNING id, status, created_at`,
        [req.params.businessId, req.user.userId, hashSecureCode(invitationCode), hashSecureCode(cancellationCode)]
      );
      return res.status(201).json({ invitation: result.rows[0], invitationCode, cancellationCode, expires: null });
    } catch (error) {
      console.error("Create branch invitation failed:", error.message);
      return res.status(500).json({ error: "Unable to create branch invitation." });
    }
  });

  router.post("/invitations/redeem", authenticateToken, async (req, res) => {
    const invitationCode = typeof req.body.invitationCode === "string" ? req.body.invitationCode.trim().toUpperCase() : "";
    const shopId = typeof req.body.shopId === "string" ? req.body.shopId : "";
    if (!invitationCode || !shopId) return res.status(400).json({ error: "Enter the invitation code while signed in to the branch being connected." });

    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;
      const inviteResult = await client.query(
        `SELECT id, business_id, status FROM business_branch_invitations
         WHERE invitation_code_hash = $1 FOR UPDATE`,
        [hashSecureCode(invitationCode)]
      );
      const invite = inviteResult.rows[0];
      if (!invite || invite.status !== "pending") {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(404).json({ error: "This invitation is invalid, cancelled or already used." });
      }
      const shopResult = await client.query(
        "SELECT id, name, business_id, archived_at FROM shops WHERE id = $1 FOR UPDATE",
        [shopId]
      );
      const shop = shopResult.rows[0];
      const businessState = await client.query(
        "SELECT status FROM businesses WHERE id = $1 FOR UPDATE",
        [invite.business_id]
      );
      if (!businessState.rows.length || businessState.rows[0].status !== "active") {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(409).json({ error: "The destination business is not active." });
      }
      if (!shop || shop.archived_at || shop.business_id) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(409).json({ error: "This branch is unavailable or already belongs to a business." });
      }
      const branchOwner = await client.query(
        `SELECT role FROM shop_users WHERE shop_id = $1 AND user_id = $2
         AND role IN ('owner', 'manager') LIMIT 1`,
        [shopId, req.user.userId]
      );
      if (!branchOwner.rows.length) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(403).json({ error: "Only an owner or manager of this unlinked branch can redeem its invitation." });
      }
      await client.query("UPDATE shops SET business_id = $1 WHERE id = $2 AND business_id IS NULL", [invite.business_id, shopId]);
      await client.query(
        `INSERT INTO business_users (business_id, user_id, role, status)
         VALUES ($1, $2, 'manager', 'active')
         ON CONFLICT (business_id, user_id)
         DO UPDATE SET role = CASE WHEN business_users.role = 'owner' THEN 'owner' ELSE 'manager' END,
           status = 'active', updated_at = NOW()`,
        [invite.business_id, req.user.userId]
      );
      await client.query(
        `UPDATE business_branch_invitations
         SET status = 'redeemed', redeemed_by = $2, redeemed_shop_id = $3, redeemed_at = NOW()
         WHERE id = $1 AND status = 'pending'`,
        [invite.id, req.user.userId, shopId]
      );
      await client.query("COMMIT"); transactionStarted = false;
      return res.json({ message: "Branch connected to the business successfully.", shop: { id: shop.id, name: shop.name }, businessId: invite.business_id });
    } catch (error) {
      console.error("Redeem branch invitation failed:", error.message, error.code);
      if (client && transactionStarted) { try { await client.query("ROLLBACK"); } catch (_) {} }
      return res.status(500).json({ error: "Unable to connect this branch. No branch history was deleted." });
    } finally { if (client) client.release(); }
  });

  router.post("/invitations/cancel", authenticateToken, async (req, res) => {
    const invitationId = typeof req.body.invitationId === "string" ? req.body.invitationId : "";
    const cancellationCode = typeof req.body.cancellationCode === "string" ? req.body.cancellationCode.trim().toUpperCase() : "";
    if (!invitationId || !cancellationCode) return res.status(400).json({ error: "Invitation ID and its separate cancellation code are required." });
    try {
      const result = await pool.query(
        `UPDATE business_branch_invitations i SET status = 'cancelled', cancelled_at = NOW()
         WHERE i.id = $1 AND i.status = 'pending' AND i.cancellation_code_hash = $2
           AND EXISTS (SELECT 1 FROM business_users bu
             WHERE bu.business_id = i.business_id AND bu.user_id = $3
               AND bu.status = 'active' AND bu.role IN ('owner', 'manager'))
         RETURNING i.id, i.status, i.cancelled_at`,
        [invitationId, hashSecureCode(cancellationCode), req.user.userId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Invitation not found, already used, cancelled or cancellation code is incorrect." });
      return res.json({ message: "Unused invitation cancelled.", invitation: result.rows[0] });
    } catch (error) {
      console.error("Cancel branch invitation failed:", error.message);
      return res.status(500).json({ error: "Unable to cancel this invitation." });
    }
  });

  router.post("/businesses/:businessId/branches/:shopId/removal-code", authenticateToken, async (req, res) => {
    try {
      if (!await requireBusinessManager(req, res)) return;
      const shopResult = await pool.query(
        "SELECT id FROM shops WHERE id = $1 AND business_id = $2 AND archived_at IS NULL",
        [req.params.shopId, req.params.businessId]
      );
      if (!shopResult.rows.length) return res.status(404).json({ error: "Active branch not found in this business." });
      const countResult = await pool.query("SELECT COUNT(*)::int AS count FROM shops WHERE business_id = $1 AND archived_at IS NULL", [req.params.businessId]);
      if (countResult.rows[0].count <= 1) return res.status(409).json({ error: "A business must keep at least one active branch." });
      const removalCode = createSecureCode();
      const result = await pool.query(
        `INSERT INTO branch_removal_challenges (business_id, shop_id, created_by, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '15 minutes') RETURNING id, expires_at`,
        [req.params.businessId, req.params.shopId, req.user.userId, hashSecureCode(removalCode)]
      );
      return res.status(201).json({ challenge: result.rows[0], removalCode, expiresInMinutes: 15 });
    } catch (error) {
      console.error("Create branch removal code failed:", error.message);
      return res.status(500).json({ error: "Unable to generate branch removal code." });
    }
  });

  router.post("/businesses/:businessId/branches/:shopId/remove", authenticateToken, async (req, res) => {
    const removalCode = typeof req.body.removalCode === "string" ? req.body.removalCode.trim().toUpperCase() : "";
    if (!removalCode) return res.status(400).json({ error: "The separate branch removal code is required." });
    let client;
    let transactionStarted = false;
    try {
      if (!await requireBusinessManager(req, res)) return;
      client = await pool.connect(); await client.query("BEGIN"); transactionStarted = true;
      const activeBusiness = await client.query(
        "SELECT id FROM businesses WHERE id = $1 AND status = 'active' FOR UPDATE",
        [req.params.businessId]
      );
      if (!activeBusiness.rows.length) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(409).json({ error: "The business is not active." });
      }
      const challengeResult = await client.query(
        `SELECT id FROM branch_removal_challenges
         WHERE business_id = $1 AND shop_id = $2 AND code_hash = $3
           AND used_at IS NULL AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [req.params.businessId, req.params.shopId, hashSecureCode(removalCode)]
      );
      if (!challengeResult.rows.length) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(404).json({ error: "Removal code is invalid, expired or already used." });
      }
      const countResult = await client.query("SELECT COUNT(*)::int AS count FROM shops WHERE business_id = $1 AND archived_at IS NULL", [req.params.businessId]);
      if (countResult.rows[0].count <= 1) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(409).json({ error: "A business must keep at least one active branch." });
      }
      const archived = await client.query(
        `UPDATE shops SET archived_at = NOW()
         WHERE id = $1 AND business_id = $2 AND archived_at IS NULL
         RETURNING id, name, archived_at`,
        [req.params.shopId, req.params.businessId]
      );
      if (!archived.rows.length) {
        await client.query("ROLLBACK"); transactionStarted = false;
        return res.status(404).json({ error: "Active branch not found." });
      }
      await client.query("UPDATE branch_removal_challenges SET used_at = NOW() WHERE id = $1", [challengeResult.rows[0].id]);
      await client.query("COMMIT"); transactionStarted = false;
      return res.json({ message: "Branch archived. Its sales, stock and financial history remain preserved.", branch: archived.rows[0] });
    } catch (error) {
      console.error("Archive branch failed:", error.message, error.code);
      if (client && transactionStarted) { try { await client.query("ROLLBACK"); } catch (_) {} }
      return res.status(500).json({ error: "Unable to archive this branch." });
    } finally { if (client) client.release(); }
  });

  router.get("/businesses/:businessId/profile", authenticateToken, async (req, res) => {
    try {
      const role = await getBusinessRole(req.params.businessId, req.user.userId);
      if (!role) return res.status(403).json({ error: "You do not belong to this business." });
      const result = await pool.query(
        `SELECT id, name, slug, logo_url, brand_settings, contact_details,
                location_details, feature_settings, billing_status,
                billing_exempt, trial_started_at, trial_ends_at,
                monthly_price_kes
         FROM businesses WHERE id = $1 AND status = 'active'`,
        [req.params.businessId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Business not found." });
      return res.json({ business: result.rows[0], role });
    } catch (error) {
      console.error("Business profile load failed:", error.message);
      return res.status(500).json({ error: "Unable to load business profile." });
    }
  });

  router.patch("/businesses/:businessId/profile", authenticateToken, async (req, res) => {
    try {
      const role = await getBusinessRole(req.params.businessId, req.user.userId);
      if (!role || !["owner", "manager"].includes(role)) {
        return res.status(403).json({ error: "Only this business's owner or manager can edit its profile." });
      }
      const body = req.body || {};
      const name = typeof body.name === "string" ? body.name.trim() : null;
      if (name !== null && (name.length < 2 || name.length > 160)) {
        return res.status(400).json({ error: "Business name must be between 2 and 160 characters." });
      }
      const logoUrl = body.logoUrl === undefined ? undefined : body.logoUrl;
      if (logoUrl !== undefined && logoUrl !== null &&
          (typeof logoUrl !== "string" || logoUrl.length > 2048 ||
           !/^https:\/\//i.test(logoUrl))) {
        return res.status(400).json({ error: "Logo must be a valid HTTPS image URL." });
      }
      const jsonFields = [
        ["brandSettings", "brand_settings"],
        ["contactDetails", "contact_details"],
        ["locationDetails", "location_details"],
        ["featureSettings", "feature_settings"]
      ];
      const updates = [];
      const values = [];
      if (name !== null) { values.push(name); updates.push(`name = ${values.length}`); }
      if (logoUrl !== undefined) { values.push(logoUrl); updates.push(`logo_url = ${values.length}`); }
      for (const [inputKey, column] of jsonFields) {
        if (body[inputKey] !== undefined) {
          const value = body[inputKey];
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return res.status(400).json({ error: `${inputKey} must be an object.` });
          }
          if (inputKey === "featureSettings") {
            const allowedFeatures = new Set(["suppliers", "purchases", "transfers", "customers", "expenses", "cash", "reports"]);
            for (const [key, enabled] of Object.entries(value)) {
              if (!allowedFeatures.has(key) || typeof enabled !== "boolean") {
                return res.status(400).json({ error: "Feature settings must contain only supported feature names with true/false values." });
              }
            }
          }
          const encoded = JSON.stringify(value);
          if (encoded.length > 12000) return res.status(400).json({ error: `${inputKey} is too large.` });
          values.push(encoded);
          updates.push(`${column} = ${values.length}::jsonb`);
        }
      }
      if (!updates.length) return res.status(400).json({ error: "No supported profile changes were supplied." });
      updates.push("updated_at = NOW()");
      values.push(req.params.businessId);
      const result = await pool.query(
        `UPDATE businesses SET ${updates.join(", ")}
         WHERE id = ${values.length} AND status = 'active'
         RETURNING id, name, slug, logo_url, brand_settings, contact_details, location_details, feature_settings`,
        values
      );
      if (!result.rows.length) return res.status(404).json({ error: "Business not found." });
      return res.json({ message: "Business profile updated.", business: result.rows[0] });
    } catch (error) {
      console.error("Business profile update failed:", error.message);
      return res.status(500).json({ error: "Unable to update business profile." });
    }
  });

  router.get("/platform-session", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           b.id AS business_id,
           b.name AS business_name,
           b.slug AS business_slug,
           b.status AS business_status,
           b.billing_status,
           b.billing_exempt,
           b.trial_started_at,
           b.trial_ends_at,
           b.monthly_price_kes,
           b.additional_branch_discount_kes,
           b.branch_discount_after_count,
           (SELECT COUNT(*)::INTEGER FROM shops active_branch
             WHERE active_branch.business_id = b.id
               AND active_branch.archived_at IS NULL) AS active_branch_count,
           b.logo_url,
           b.brand_settings,
           b.feature_settings,
           b.contact_details,
           b.location_details,
           COALESCE(bu.role, su.role) AS access_role,
           s.id AS shop_id,
           s.name AS shop_name
         FROM shops s
         LEFT JOIN businesses b ON b.id = s.business_id
         LEFT JOIN business_users bu
           ON bu.business_id = b.id AND bu.user_id = $1 AND bu.status = 'active'
         LEFT JOIN shop_users su ON su.shop_id = s.id AND su.user_id = $1
         LEFT JOIN staff_account_approvals sa
           ON sa.shop_id = s.id AND sa.user_id = $1
         WHERE s.archived_at IS NULL
           AND (COALESCE(bu.role, su.role) <> 'staff' OR sa.status IS NULL OR sa.status = 'approved')
           AND ((b.id IS NOT NULL AND b.status = 'active' AND (bu.id IS NOT NULL OR su.id IS NOT NULL))
             OR (s.business_id IS NULL AND su.id IS NOT NULL))
         ORDER BY b.name ASC NULLS LAST, s.name ASC`,
        [req.user.userId]
      );

      const businessesById = new Map();
      const unlinkedShops = [];
      for (const row of result.rows) {
        if (!row.business_id) {
          unlinkedShops.push({ shop_id: row.shop_id, shop_name: row.shop_name, role: row.access_role, business_id: null, business_name: null });
          continue;
        }
        if (!businessesById.has(row.business_id)) {
          businessesById.set(row.business_id, {
            id: row.business_id, name: row.business_name, slug: row.business_slug,
            status: row.business_status, role: row.access_role,
            billingStatus: row.billing_status, billingExempt: row.billing_exempt,
            trialStartedAt: row.trial_started_at, trialEndsAt: row.trial_ends_at,
            monthlyPriceKes: row.monthly_price_kes,
            branchPricing: calculateBranchSubscription({
              activeBranchCount: Number(row.active_branch_count || 0),
              billingExempt: Boolean(row.billing_exempt),
              monthlyPriceKes: Number(row.monthly_price_kes || 50),
              discountAfterCount: Number(row.branch_discount_after_count || 3),
              discountKes: Number(row.additional_branch_discount_kes || 0)
            }),
            logoUrl: row.logo_url,
            brandSettings: row.brand_settings || {}, featureSettings: row.feature_settings || {},
            contactDetails: row.contact_details || {}, locationDetails: row.location_details || {},
            shops: []
          });
        }
        businessesById.get(row.business_id).shops.push({ shop_id: row.shop_id, shop_name: row.shop_name, role: row.access_role });
      }
      return res.status(200).json({
        message: "Platform session verified",
        user: { id: req.user.userId },
        businesses: Array.from(businessesById.values()),
        unlinkedShops
      });
    } catch (error) {
      console.error("Platform session failed:", error.message);

      return res.status(500).json({
        error: "Unable to load business and branch access"
      });
    }
  });

  return router;
};
