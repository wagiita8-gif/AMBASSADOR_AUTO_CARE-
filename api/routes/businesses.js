const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

module.exports = function createBusinessRouter({ pool, authenticateToken, createToken }) {
  const router = express.Router();

  router.post("/register", async (req, res) => {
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
        "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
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

      const token = createToken(user.id);
      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        message: "Business account created successfully.",
        user,
        business,
        shop: { id: shop.id, name: shop.name },
        token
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

  router.get("/platform-session", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           b.id AS business_id,
           b.name AS business_name,
           b.slug AS business_slug,
           b.status AS business_status,
           COALESCE(bu.role, su.role) AS access_role,
           s.id AS shop_id,
           s.name AS shop_name,
           s.business_id
         FROM shops s
         INNER JOIN businesses b
           ON b.id = s.business_id
         LEFT JOIN business_users bu
           ON bu.business_id = b.id
          AND bu.user_id = $1
          AND bu.status = 'active'
         LEFT JOIN shop_users su
           ON su.shop_id = s.id
          AND su.user_id = $1
         WHERE b.status = 'active'
           AND (bu.id IS NOT NULL OR su.id IS NOT NULL)
         ORDER BY b.name ASC, s.name ASC`,
        [req.user.userId]
      );

      const businessesById = new Map();

      for (const row of result.rows) {
        if (!businessesById.has(row.business_id)) {
          businessesById.set(row.business_id, {
            id: row.business_id,
            name: row.business_name,
            slug: row.business_slug,
            status: row.business_status,
            role: row.access_role,
            shops: []
          });
        }

        const business = businessesById.get(row.business_id);

        // Business owners/managers can see every branch in their business.
        // Staff only see branches where they have a shop_users assignment.
        business.shops.push({
          shop_id: row.shop_id,
          shop_name: row.shop_name,
          role: row.access_role
        });
      }

      return res.status(200).json({
        message: "Platform session verified",
        user: { id: req.user.userId },
        businesses: Array.from(businessesById.values())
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
