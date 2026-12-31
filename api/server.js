
const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { normalizeStaffReassignments } = require("./lib/staff-reassignment");
const { reassignStaff, StaffReassignmentError } = require("./lib/staff-reassignment-service");
const { createDbRateLimiter } = require("./lib/db-rate-limiter");

const app = express();
// Render terminates TLS at one trusted proxy hop; use its forwarded client IP.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;

// --------------------------------------------------
// MIDDLEWARE
// --------------------------------------------------

app.use(express.json());

const allowedFrontendOrigins = new Set(
  String(process.env.FRONTEND_ORIGIN || "")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean)
);

app.use(
  cors({
    origin(origin, callback) {
      // Permit server-to-server requests without an Origin header.
      if (!origin || allowedFrontendOrigins.has(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin is not allowed by CORS"));
    }
  })
);

// --------------------------------------------------
// DATABASE CONNECTION
// --------------------------------------------------

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: true
  }
});

app.locals.pool = pool;

const rateLimitSecret = process.env.RATE_LIMIT_SECRET || process.env.JWT_SECRET || "";
const loginIpLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-login-ip",
  maxRequests: 40, windowMs: 15 * 60 * 1000,
  key: req => req.ip || req.socket?.remoteAddress || "unknown"
});
const authActionIpLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-action-ip",
  maxRequests: 10, windowMs: 60 * 60 * 1000,
  key: req => req.ip || req.socket?.remoteAddress || "unknown"
});
const authActionAccountLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-action-account-ip",
  maxRequests: 4, windowMs: 60 * 60 * 1000,
  key: req => `${req.ip || req.socket?.remoteAddress || "unknown"}:${typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "missing"}`
});
const loginAccountLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-login-account-ip",
  maxRequests: 8, windowMs: 15 * 60 * 1000,
  key: req => `${req.ip || req.socket?.remoteAddress || "unknown"}:${typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "missing"}`
});
const registerIpLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-register-ip",
  maxRequests: 5, windowMs: 60 * 60 * 1000,
  key: req => req.ip || req.socket?.remoteAddress || "unknown"
});
const registerAccountLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-register-account-ip",
  maxRequests: 3, windowMs: 60 * 60 * 1000,
  key: req => `${req.ip || req.socket?.remoteAddress || "unknown"}:${typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "missing"}`
});
const ownerSetupLimit = createDbRateLimiter({
  pool, secret: rateLimitSecret, scope: "auth-owner-setup-ip",
  maxRequests: 5, windowMs: 60 * 60 * 1000,
  key: req => req.ip || req.socket?.remoteAddress || "unknown"
});

// --------------------------------------------------
// HELPER FUNCTIONS
// --------------------------------------------------

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createToken(userId, authVersion = 0) {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured");
  }

  return jwt.sign(
    { userId, authVersion },
    process.env.JWT_SECRET,
    { expiresIn: "2h" }
  );
}

// --------------------------------------------------
// AUTHENTICATION MIDDLEWARE
// --------------------------------------------------

function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Authentication token required"
    });
  }

  const token = authHeader.split(" ")[1];

  if (!process.env.JWT_SECRET) {
    return res.status(500).json({
      error: "Authentication is not configured"
    });
  }

  jwt.verify(token, process.env.JWT_SECRET, (error, decoded) => {
    if (
      error ||
      !decoded ||
      typeof decoded.userId !== "string"
    ) {
      return res.status(403).json({
        error: "Invalid or expired token"
      });
    }

    pool.query("SELECT auth_token_version FROM users WHERE id = $1", [decoded.userId])
      .then(result => {
        if (!result.rows.length || Number(result.rows[0].auth_token_version || 0) !== Number(decoded.authVersion || 0)) {
          return res.status(403).json({ error: "Your session is no longer valid. Please sign in again." });
        }
        req.user = decoded;
        next();
      })
      .catch(queryError => {
        console.error("Session version check failed:", queryError.message);
        return res.status(503).json({ error: "Unable to verify your session right now." });
      });
  });
}

// --------------------------------------------------
// SHOP ROLE MIDDLEWARE
// --------------------------------------------------

function requireShopRole(allowedRoles = []) {
  return async (req, res, next) => {
    try {
      const { shopId } = req.params;

      const result = await pool.query(
        `SELECT COALESCE(bu.role, su.role) AS role,
                CASE
                  WHEN s.business_id IS NULL THEN TRUE
                  WHEN b.billing_exempt = TRUE THEN TRUE
                  WHEN ($3::boolean = FALSE AND b.billing_enforcement_enabled = FALSE) THEN TRUE
                  WHEN b.billing_status = 'trial' AND b.trial_ends_at > NOW() THEN TRUE
                  WHEN b.billing_status = 'active' AND b.paid_through_at > NOW() THEN TRUE
                  ELSE FALSE
                END AS billing_allowed
         FROM shops s
         LEFT JOIN businesses b ON b.id = s.business_id
         LEFT JOIN business_users bu
           ON bu.business_id = s.business_id
          AND bu.user_id = $1
          AND bu.status = 'active'
         LEFT JOIN shop_users su
           ON su.shop_id = s.id
          AND su.user_id = $1
         LEFT JOIN staff_account_approvals sa
           ON sa.shop_id = s.id
          AND sa.user_id = $1
         WHERE s.id = $2
           AND s.archived_at IS NULL
           AND (bu.id IS NOT NULL OR su.id IS NOT NULL)
           AND (COALESCE(bu.role, su.role) <> 'staff' OR sa.status IS NULL OR sa.status = 'approved')`,
        [req.user.userId, shopId, process.env.BILLING_ENFORCEMENT_ENABLED === "true"]
      );

      if (result.rows.length === 0) {
        return res.status(403).json({
          error: "You do not belong to this shop"
        });
      }

      if (!result.rows[0].billing_allowed) {
        return res.status(402).json({ error: "This business's trial or paid subscription has ended. An owner must renew the subscription to continue." });
      }

      const userRole = result.rows[0].role;

      if (
        allowedRoles.length > 0 &&
        !allowedRoles.includes(userRole)
      ) {
        return res.status(403).json({
          error: "Insufficient permissions"
        });
      }

      req.shopRole = userRole;
      next();

    } catch (error) {
      console.error("Shop role check failed:", error.message);

      return res.status(500).json({
        error: "Unable to verify shop permissions"
      });
    }
  };
}

// --------------------------------------------------
// API HOME
// --------------------------------------------------

app.get("/", (req, res) => {
  res.json({
    status: "online",
    name: "Ambassadors Auto Care API"
  });
});

// --------------------------------------------------
// DATABASE HEALTH CHECK
// --------------------------------------------------

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      status: "healthy",
      database: "connected"
    });

  } catch (error) {
    console.error(
      "Health check failed:",
      error.message,
      error.code
    );

    res.status(503).json({
      status: "unavailable",
      database: "disconnected"
    });
  }
});

// --------------------------------------------------
// ONE-TIME SHOP OWNER SETUP
// --------------------------------------------------

app.post("/api/auth/setup-owner", ownerSetupLimit, async (req, res) => {
  let client;
  let transactionStarted = false;

  try {
    const { email, password, setupSecret } = req.body;

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      typeof setupSecret !== "string" ||
      !isValidEmail(email) ||
      password.length < 12
    ) {
      return res.status(400).json({
        error: "Valid email, password (at least 12 characters), and setup secret required"
      });
    }

    if (!process.env.OWNER_SETUP_SECRET) {
      return res.status(500).json({
        error: "Owner setup is not configured"
      });
    }

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({
        error: "Authentication is not configured"
      });
    }

    if (setupSecret !== process.env.OWNER_SETUP_SECRET) {
      return res.status(403).json({
        error: "Invalid setup secret"
      });
    }

    client = await pool.connect();

    await client.query("BEGIN");
    transactionStarted = true;

    const shop = await client.query(
      `SELECT id
       FROM shops
       WHERE id = $1
       FOR UPDATE`,
      ["fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824"]
    );

    if (shop.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(404).json({
        error: "Shop not found"
      });
    }

    const shopId = shop.rows[0].id;

    const existingOwner = await client.query(
      `SELECT id
       FROM shop_users
       WHERE shop_id = $1
       AND role = 'owner'`,
      [shopId]
    );

    if (existingOwner.rows.length > 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(409).json({
        error: "Owner setup has already been completed"
      });
    }

    const normalizedEmail = normalizeEmail(email);
    const passwordHash = await bcrypt.hash(password, 12);

    const user = await client.query(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id, email`,
      [normalizedEmail, passwordHash]
    );

    await client.query(
      `INSERT INTO shop_users (shop_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [shopId, user.rows[0].id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    const token = createToken(user.rows[0].id);

    return res.status(201).json({
      message: "Shop owner created successfully",
      user: user.rows[0],
      token
    });

  } catch (error) {
    console.error(
      "Owner setup failed:",
      error.message,
      error.code
    );

    if (client && transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Rollback failed:", rollbackError.message);
      }
    }

    if (error.code === "23505") {
      return res.status(409).json({
        error: "An account with this email already exists"
      });
    }

    return res.status(500).json({
      error: "Owner setup failed"
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

// --------------------------------------------------
// USER LOGIN
// --------------------------------------------------

app.post("/api/auth/login", loginIpLimit, loginAccountLimit, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !isValidEmail(email)
    ) {
      return res.status(400).json({
        error: "Valid email and password required"
      });
    }

    const normalizedEmail = normalizeEmail(email);

    const result = await pool.query(
      `SELECT id, email, password_hash, email_verified_at, auth_token_version
       FROM users
       WHERE email = $1`,
      [normalizedEmail]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    const user = result.rows[0];

    const passwordMatches = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!passwordMatches) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    if (!user.email_verified_at) {
      return res.status(403).json({ error: "Please verify your email address before signing in. You can request a new verification email." });
    }

    const token = createToken(user.id, user.auth_token_version || 0);

    return res.json({
      message: "Login successful",
      user: {
        id: user.id,
        email: user.email
      },
      token
    });

  } catch (error) {
    console.error("Login failed:", error.message);

    return res.status(500).json({
      error: "Login failed"
    });
  }
});
// --------------------------------------------------
// LIST SHOP STAFF
// --------------------------------------------------

app.get(
  "/api/shops/:shopId/staff",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           u.id,
           u.email,
           COALESCE(bu.role, su.role) AS role,
           CASE WHEN COALESCE(bu.role, su.role) = 'staff'
             THEN COALESCE(sa.status, 'approved') ELSE 'approved' END AS approval_status,
           COALESCE(bu.created_at, su.created_at, su.created_at) AS created_at
         FROM users u
         LEFT JOIN shop_users su
           ON su.user_id = u.id
          AND su.shop_id = $1
         LEFT JOIN business_users bu
           ON bu.user_id = u.id
          AND bu.business_id = (
            SELECT business_id
            FROM shops
            WHERE id = $1
          )
          AND bu.status = 'active'
         LEFT JOIN staff_account_approvals sa
           ON sa.shop_id = $1 AND sa.user_id = u.id
         WHERE su.user_id IS NOT NULL
            OR bu.user_id IS NOT NULL
         ORDER BY COALESCE(bu.created_at, su.created_at) ASC`,
        [req.params.shopId]
      );

      return res.status(200).json({
        staff: result.rows
      });

    } catch (error) {
      console.error("Staff listing failed:", error.message);

      return res.status(500).json({
        error: "Unable to load shop accounts"
      });
    }
  }
);
// --------------------------------------------------
// CREATE SHOP STAFF
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/staff",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      const { email, password, role } = req.body;

      if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        !isValidEmail(email) ||
        password.length < 12 ||
        !["manager", "staff"].includes(role)
      ) {
        return res.status(400).json({
          error: "Valid email, password and role required"
        });
      }

      // Owner and manager have equal operational authority.
      // The owner role itself cannot be assigned through this endpoint.

      const normalizedEmail = normalizeEmail(email);

      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const passwordHash = await bcrypt.hash(password, 12);

      const user = await client.query(
        `INSERT INTO users (email, password_hash)
         VALUES ($1, $2)
         RETURNING id, email`,
        [normalizedEmail, passwordHash]
      );

      await client.query(
        `INSERT INTO shop_users (shop_id, user_id, role)
         VALUES ($1, $2, $3)`,
        [req.params.shopId, user.rows[0].id, role]
      );

      if (role === "staff") {
        const shopBusiness = await client.query(
          `SELECT business_id FROM shops WHERE id = $1 FOR SHARE`,
          [req.params.shopId]
        );
        const businessId = shopBusiness.rows[0]?.business_id || null;
        const approvalStatus = req.shopRole === "owner" ? "approved" : "pending";
        await client.query(
          `INSERT INTO staff_account_approvals
            (shop_id, user_id, business_id, requested_by, status, reviewed_by, reviewed_at)
           VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $5 = 'approved' THEN $4 ELSE NULL END,
             CASE WHEN $5 = 'approved' THEN NOW() ELSE NULL END)`,
          [req.params.shopId, user.rows[0].id, businessId, req.user.userId, approvalStatus]
        );
      }

      if (role === "manager") {
        const shopBusiness = await client.query(
          `SELECT business_id
           FROM shops
           WHERE id = $1
           FOR SHARE`,
          [req.params.shopId]
        );

        const businessId = shopBusiness.rows[0]?.business_id;

        if (businessId) {
          await client.query(
            `INSERT INTO business_users (business_id, user_id, role)
             VALUES ($1, $2, 'manager')
             ON CONFLICT (business_id, user_id)
             DO UPDATE SET role = 'manager',
                           status = 'active',
                           updated_at = NOW()`,
            [businessId, user.rows[0].id]
          );
        }
      }

      await client.query("COMMIT");
      transactionStarted = false;

      const accountStatus = role === "staff"
        ? (req.shopRole === "owner" ? "approved" : "pending")
        : "active";
      return res.status(201).json({
        message: accountStatus === "pending"
          ? "Staff account created and is waiting for business owner approval."
          : "Staff account created successfully.",
        user: user.rows[0],
        role,
        status: accountStatus
      });

    } catch (error) {
      console.error(
        "Staff creation failed:",
        error.message,
        error.code
      );

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Rollback failed:", rollbackError.message);
        }
      }

      if (error.code === "23505") {
        return res.status(409).json({
          error: "This email is already registered"
        });
      }

      return res.status(500).json({
        error: "Staff account creation failed"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);


// --------------------------------------------------
// OWNER-ONLY STAFF BRANCH MOVE / TWO-PERSON SWAP
// --------------------------------------------------

app.post(
  "/api/businesses/:businessId/staff/reassign",
  authenticateToken,
  async (req, res) => {
    try {
      const assignments = normalizeStaffReassignments(req.body?.assignments);
      const result = await reassignStaff({
        pool,
        businessId: req.params.businessId,
        actorUserId: req.user.userId,
        assignments
      });
      return res.status(200).json(result);
    } catch (error) {
      if (error instanceof TypeError) {
        return res.status(400).json({ error: error.message });
      }
      if (error instanceof StaffReassignmentError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Staff reassignment failed:", error.message, error.code);
      return res.status(500).json({ error: "Staff reassignment failed; no assignments were changed." });
    }
  }
);

// Owner-only audit history for staff branch moves.
app.get(
  "/api/businesses/:businessId/staff/assignment-history",
  authenticateToken,
  async (req, res) => {
    try {
      const owner = await pool.query(
        `SELECT 1 FROM business_users
         WHERE business_id = $1 AND user_id = $2
           AND role = 'owner' AND status = 'active'`,
        [req.params.businessId, req.user.userId]
      );
      if (!owner.rows.length) {
        return res.status(403).json({ error: "Only the business owner can view staff assignment history." });
      }

      const history = await pool.query(
        `SELECT h.id, h.user_id, u.email,
                h.from_shop_id, source.name AS from_branch,
                h.to_shop_id, destination.name AS to_branch,
                h.previous_approval_status, h.keep_source_access, h.moved_at
         FROM staff_branch_assignment_history h
         JOIN users u ON u.id = h.user_id
         JOIN shops source ON source.id = h.from_shop_id
         JOIN shops destination ON destination.id = h.to_shop_id
         WHERE h.business_id = $1
         ORDER BY h.moved_at DESC
         LIMIT 100`,
        [req.params.businessId]
      );
      return res.json({ history: history.rows });
    } catch (error) {
      console.error("Staff assignment history failed:", error.message);
      return res.status(500).json({ error: "Unable to load staff assignment history." });
    }
  }
);

// --------------------------------------------------
// OWNER APPROVAL FOR MANAGER-CREATED STAFF ACCOUNTS
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/staff/:userId/approve",
  authenticateToken,
  requireShopRole(["owner"]),
  async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE staff_account_approvals
            SET status = 'approved',
                reviewed_by = $3,
                reviewed_at = NOW(),
                updated_at = NOW()
          WHERE shop_id = $1
            AND user_id = $2
            AND status = 'pending'
          RETURNING id, shop_id, user_id, status, reviewed_at`,
        [req.params.shopId, req.params.userId, req.user.userId]
      );
      if (!result.rows.length) {
        return res.status(404).json({ error: "Pending staff approval request not found." });
      }
      return res.json({
        message: "Staff account approved. The account can now access its assigned branch.",
        approval: result.rows[0]
      });
    } catch (error) {
      console.error("Staff approval failed:", error.message);
      return res.status(500).json({ error: "Unable to approve this staff account." });
    }
  }
);

// --------------------------------------------------
// RECORD PURCHASED STOCK
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/products/:productId/purchase",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      const { shopId, productId } = req.params;
      const { quantity, unitCost, supplierName, notes } = req.body;

      if (
        !Number.isSafeInteger(quantity) ||
        quantity <= 0 ||
        typeof unitCost !== "number" ||
        !Number.isFinite(unitCost) ||
        unitCost <= 0 ||
        typeof supplierName !== "string" ||
        !supplierName.trim() ||
        (
          notes !== undefined &&
          typeof notes !== "string"
        )
      ) {
        return res.status(400).json({
          error: "Valid quantity, purchase cost and supplier name required"
        });
      }

      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const product = await client.query(
        `SELECT id, name, quantity
         FROM products
         WHERE id = $1 AND shop_id = $2
         FOR UPDATE`,
        [productId, shopId]
      );

      if (product.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Product not found"
        });
      }

      const updatedProduct = await client.query(
        `UPDATE products
         SET quantity = quantity + $1
         WHERE id = $2 AND shop_id = $3
         RETURNING id, name, quantity`,
        [quantity, productId, shopId]
      );

      await client.query(
        `INSERT INTO stock_movements (
          shop_id,
          product_id,
          user_id,
          movement_type,
          quantity,
          unit_cost,
          supplier_name,
          notes
        )
        VALUES ($1, $2, $3, 'purchase', $4, $5, $6, $7)`,
        [
          shopId,
          productId,
          req.user.userId,
          quantity,
          unitCost,
          supplierName.trim(),
          typeof notes === "string" ? notes.trim() || null : null
        ]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        message: "Purchased stock recorded successfully",
        product: updatedProduct.rows[0],
        quantityAdded: quantity
      });

    } catch (error) {
      console.error("Purchase recording failed:", error.message);

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Rollback failed:", rollbackError.message);
        }
      }

      return res.status(500).json({
        error: "Unable to record purchased stock"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// --------------------------------------------------
// RECORD PRODUCT SALE
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/products/:productId/sale",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      const { shopId, productId } = req.params;
      const { quantity, notes } = req.body;

      if (
        !Number.isSafeInteger(quantity) ||
        quantity <= 0
      ) {
        return res.status(400).json({
          error: "Quantity must be a positive integer"
        });
      }

      if (
        notes !== undefined &&
        typeof notes !== "string"
      ) {
        return res.status(400).json({
          error: "Notes must be text"
        });
      }

      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const productResult = await client.query(
        `SELECT id, name, quantity, selling_price
         FROM products
         WHERE id = $1 AND shop_id = $2
         FOR UPDATE`,
        [productId, shopId]
      );

      if (productResult.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Product not found"
        });
      }

      const product = productResult.rows[0];

      if (Number(product.quantity) < quantity) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(400).json({
          error: "Insufficient stock",
          available: Number(product.quantity),
          requested: quantity
        });
      }

      const unitPrice = Number(product.selling_price);

      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(400).json({
          error: "Invalid product selling price"
        });
      }

      const updateResult = await client.query(
        `UPDATE products
         SET quantity = quantity - $1
         WHERE id = $2 AND shop_id = $3
         RETURNING id, name, quantity, selling_price`,
        [quantity, productId, shopId]
      );

      await client.query(
        `INSERT INTO stock_movements (
          shop_id,
          product_id,
          user_id,
          movement_type,
          quantity,
          unit_price,
          notes
        )
        VALUES ($1, $2, $3, 'sale', $4, $5, $6)`,
        [
          shopId,
          productId,
          req.user.userId,
          quantity,
          unitPrice,
          notes ? notes.trim() || null : null
        ]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        message: "Sale recorded successfully",
        sale: {
          product: updateResult.rows[0].name,
          quantitySold: quantity,
          unitPrice,
          total: Number((unitPrice * quantity).toFixed(2)),
          remainingStock: Number(updateResult.rows[0].quantity)
        }
      });

    } catch (error) {
      console.error("Sale error:", error.message);

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Rollback failed:", rollbackError.message);
        }
      }

      return res.status(500).json({
        error: "Failed to record sale"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// --------------------------------------------------
// RECORD PHYSICAL STOCK COUNT
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/products/:productId/stock-count",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      const { shopId, productId } = req.params;
      const { physicalQuantity, reason } = req.body;

      if (
        !Number.isSafeInteger(physicalQuantity) ||
        physicalQuantity < 0
      ) {
        return res.status(400).json({
          error: "Physical quantity must be a non-negative integer"
        });
      }

      if (
        typeof reason !== "string" ||
        reason.trim() === ""
      ) {
        return res.status(400).json({
          error: "A reason for the stock count is required"
        });
      }

      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const productResult = await client.query(
        `SELECT id, name, quantity
         FROM products
         WHERE id = $1 AND shop_id = $2
         FOR UPDATE`,
        [productId, shopId]
      );

      if (productResult.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Product not found"
        });
      }

      const product = productResult.rows[0];
      const systemQuantity = Number(product.quantity);

      await client.query(
        `UPDATE products
         SET quantity = $1
         WHERE id = $2 AND shop_id = $3`,
        [physicalQuantity, productId, shopId]
      );

      const adjustmentResult = await client.query(
        `INSERT INTO stock_adjustments (
          shop_id,
          product_id,
          user_id,
          system_quantity,
          physical_quantity,
          reason
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, system_quantity, physical_quantity,
                  difference, reason, created_at`,
        [
          shopId,
          productId,
          req.user.userId,
          systemQuantity,
          physicalQuantity,
          reason.trim()
        ]
      );

      const stockDifference = physicalQuantity - systemQuantity;
      if (stockDifference !== 0) {
        await client.query(
          `INSERT INTO stock_movements (
            shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes
          )
          SELECT $1, $2, $3, $4, $5, cost_price, $6
          FROM products WHERE id = $2 AND shop_id = $1`,
          [shopId, productId, req.user.userId,
            stockDifference > 0 ? "stock_adjustment_in" : "stock_adjustment_out",
            Math.abs(stockDifference), `Stock adjustment ID: ${adjustmentResult.rows[0].id}`]
        );
      }

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        message: "Physical stock count recorded successfully",
        product: product.name,
        adjustment: adjustmentResult.rows[0]
      });

    } catch (error) {
      console.error("Stock count error:", error.message);

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Rollback failed:", rollbackError.message);
        }
      }

      return res.status(500).json({
        error: "Failed to record physical stock count"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// --------------------------------------------------
// GET SHOP INVENTORY
// --------------------------------------------------

app.get(
  "/api/shops/:shopId/products",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  async (req, res) => {
    const { shopId } = req.params;

    try {
      const result = await pool.query(
        `SELECT
           id,
           sku,
           name,
                      selling_price,
           cost_price,
           quantity,
           created_at,
           updated_at
         FROM products
         WHERE shop_id = $1
         ORDER BY name ASC`,
        [shopId]
      );

      return res.status(200).json({
        message: "Inventory retrieved successfully",
        count: result.rows.length,
        products: result.rows
      });

    } catch (error) {
      console.error("Inventory error:", error.message);

      return res.status(500).json({
        error: "Failed to retrieve inventory"
      });
    }
  }
);

// --------------------------------------------------
// INVENTORY FLOW — CLOUD STOCK INLETS AND OUTLETS
// --------------------------------------------------
app.get("/api/shops/:shopId/inventory/flow", authenticateToken,
  requireShopRole(["owner", "manager", "staff"]), async (req, res) => {
    const { shopId } = req.params;
    const from = req.query.from || null;
    const to = req.query.to || null;
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && !datePattern.test(from)) || (to && !datePattern.test(to)) ||
        (from && to && from > to)) {
      return res.status(400).json({ error: "Invalid inventory date range." });
    }
    try {
      const result = await pool.query(
        `WITH classified AS (
           SELECT sm.id, sm.product_id, p.name AS product_name, p.sku,
                  sm.movement_type, sm.quantity, sm.unit_cost, sm.unit_price,
                  sm.supplier_name, sm.notes, sm.created_at, u.email AS recorded_by,
                  CASE
                    WHEN sm.movement_type IN ('purchase','opening_stock','sale_return','sale_void',
                      'transfer_return','transfer_cancel','stock_adjustment_in') THEN 'in'
                    WHEN sm.movement_type IN ('sale','transfer','stock_adjustment_out') THEN 'out'
                    ELSE 'other'
                  END AS flow_direction
           FROM stock_movements sm
           JOIN products p ON p.id = sm.product_id AND p.shop_id = sm.shop_id
           LEFT JOIN users u ON u.id = sm.user_id
           WHERE sm.shop_id = $1
             AND ($2::date IS NULL OR sm.created_at >= $2::date)
             AND ($3::date IS NULL OR sm.created_at < $3::date + INTERVAL '1 day')
         )
         SELECT classified.*,
                COALESCE(SUM(quantity) FILTER (WHERE flow_direction = 'in') OVER (), 0) AS total_inlets,
                COALESCE(SUM(quantity) FILTER (WHERE flow_direction = 'out') OVER (), 0) AS total_outlets,
                COUNT(*) OVER () AS total_movements
         FROM classified
         ORDER BY created_at DESC
         LIMIT 500`,
        [shopId, from, to]
      );
      const movements = result.rows;
      const inlets = movements.length ? Number(movements[0].total_inlets) : 0;
      const outlets = movements.length ? Number(movements[0].total_outlets) : 0;
      const movementCount = movements.length ? Number(movements[0].total_movements) : 0;
      return res.json({ inlets, outlets, netMovement: inlets - outlets,
        movementCount, movements });
    } catch (error) {
      console.error("Inventory flow error:", error.message);
      return res.status(500).json({ error: "Could not load inventory flow." });
    }
  });

// --------------------------------------------------
// CREATE NEW PRODUCT
// --------------------------------------------------

app.post(
  "/api/shops/:shopId/products",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  async (req, res) => {
    const { shopId } = req.params;
        const {
      sku,
      name,
      sellingPrice,
      costPrice,
      quantity
    } = req.body;

    if (
      typeof sku !== "string" ||
      !sku.trim() ||
      typeof name !== "string" ||
      !name.trim()
    ) {
      return res.status(400).json({
        error: "SKU and product name are required"
      });
    }

    if (
      typeof sellingPrice !== "number" ||
      !Number.isFinite(sellingPrice) ||
      sellingPrice <= 0
    ) {
      return res.status(400).json({
        error: "Selling price must be greater than zero"
      });
    }

    const initialQuantity = quantity === undefined ? 0 : quantity;
const initialCostPrice = costPrice === undefined ? 0 : costPrice;

if (
  typeof initialCostPrice !== "number" ||
  !Number.isFinite(initialCostPrice) ||
  initialCostPrice < 0
) {
  return res.status(400).json({
    error: "Buying price must be a valid non-negative number"
  });
}
    if (
      !Number.isSafeInteger(initialQuantity) ||
      initialQuantity < 0
    ) {
      return res.status(400).json({
        error: "Quantity must be a non-negative integer"
      });
    }

    try {
      const result = await pool.query(
        `WITH new_product AS (
           INSERT INTO products (
             shop_id, sku, name, selling_price, cost_price, quantity
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING *
         ),
         opening_movement AS (
           INSERT INTO stock_movements (
             shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes
           )
           SELECT shop_id, id, $7, 'opening_stock', quantity, cost_price,
                  'Opening stock for newly created product'
           FROM new_product
           WHERE quantity > 0
           RETURNING product_id
         )
         SELECT id, sku, name, selling_price, cost_price, quantity,
                created_at, updated_at
         FROM new_product`,
        [
          shopId, sku.trim(), name.trim(), sellingPrice,
          initialCostPrice, initialQuantity, req.user.userId
        ]
      );

      return res.status(201).json({
        message: "Product created successfully",
        product: result.rows[0]
      });

    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          error: "A product with this SKU already exists"
        });
      }

      console.error("Product creation error:", error.message);

      return res.status(500).json({
        error: "Failed to create product"
      });
    }
  }
);

// --------------------------------------------------
// UPDATE PRODUCT DETAILS
// --------------------------------------------------

app.patch(
  "/api/shops/:shopId/products/:productId",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  async (req, res) => {
    const { shopId, productId } = req.params;
        const {
      sku,
      name,
      sellingPrice,
      costPrice
    } = req.body;

    const updates = [];
    const values = [];
    let index = 1;

    if (sku !== undefined) {
      if (typeof sku !== "string" || !sku.trim()) {
        return res.status(400).json({
          error: "SKU must be a non-empty string"
        });
      }

      updates.push(`sku = $${index++}`);
      values.push(sku.trim());
    }

    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        return res.status(400).json({
          error: "Name must be a non-empty string"
        });
      }

      updates.push(`name = $${index++}`);
      values.push(name.trim());
    }

    if (sellingPrice !== undefined) {
      if (
        typeof sellingPrice !== "number" ||
        !Number.isFinite(sellingPrice) ||
        sellingPrice <= 0
      ) {
        return res.status(400).json({
          error: "Selling price must be greater than zero"
        });
      }

      updates.push(`selling_price = $${index++}`);
      values.push(sellingPrice);
    }
    if (costPrice !== undefined) {
      if (
        typeof costPrice !== "number" ||
        !Number.isFinite(costPrice) ||
        costPrice < 0
      ) {
        return res.status(400).json({
          error: "Buying price must be a valid non-negative number"
        });
      }

      updates.push(`cost_price = $${index++}`);
      values.push(costPrice);
    }
    if (updates.length === 0) {
      return res.status(400).json({
        error: "Provide at least one field to update"
      });
    }

    values.push(productId, shopId);

    try {
      const result = await pool.query(
        `UPDATE products
         SET ${updates.join(", ")},
             updated_at = NOW()
         WHERE id = $${index++}
           AND shop_id = $${index}
                  RETURNING id, sku, name, selling_price,
                   cost_price, quantity, updated_at`,
        values
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Product not found"
        });
      }

      return res.status(200).json({
        message: "Product updated successfully",
        product: result.rows[0]
      });

    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          error: "A product with this SKU already exists"
        });
      }

      console.error("Product update error:", error.message);

      return res.status(500).json({
        error: "Failed to update product"
      });
    }
  }
);

// --------------------------------------------------
// DELETE PRODUCT
// --------------------------------------------------

app.delete(
  "/api/shops/:shopId/products/:productId",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      const { shopId, productId } = req.params;

      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const productResult = await client.query(
        `SELECT id, sku, name, quantity
         FROM products
         WHERE id = $1 AND shop_id = $2
         FOR UPDATE`,
        [productId, shopId]
      );

      if (productResult.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Product not found"
        });
      }

      const movementCheck = await client.query(
        `SELECT 1
         FROM stock_movements
         WHERE product_id = $1
         LIMIT 1`,
        [productId]
      );

      const adjustmentCheck = await client.query(
        `SELECT 1
         FROM stock_adjustments
         WHERE product_id = $1
         LIMIT 1`,
        [productId]
      );

      if (
        movementCheck.rows.length > 0 ||
        adjustmentCheck.rows.length > 0
      ) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(409).json({
          error: "Product has transaction history and cannot be deleted",
          suggestion: "Archive the product instead"
        });
      }

      const product = productResult.rows[0];

      await client.query(
        `DELETE FROM products
         WHERE id = $1 AND shop_id = $2`,
        [productId, shopId]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(200).json({
        message: "Product deleted successfully",
        product
      });

    } catch (error) {
      console.error("Product deletion error:", error.message);

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Rollback failed:", rollbackError.message);
        }
      }

      return res.status(500).json({
        error: "Failed to delete product"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// --------------------------------------------------
// AUTHENTICATED SESSION
// --------------------------------------------------

app.get(
  "/api/auth/session",
  authenticateToken,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           su.shop_id,
           su.role,
           s.name AS shop_name
         FROM shop_users su
         INNER JOIN shops s ON s.id = su.shop_id
         WHERE su.user_id = $1
         ORDER BY su.created_at ASC`,
        [req.user.userId]
      );

      if (result.rows.length === 0) {
        return res.status(403).json({
          error: "This account is not assigned to a shop"
        });
      }

      return res.status(200).json({
        message: "Session verified",
        user: {
          id: req.user.userId
        },
        shops: result.rows
      });

    } catch (error) {
      console.error("Session verification failed:", error.message);

      return res.status(500).json({
        error: "Unable to verify session"
      });
    }
  }
);

// --------------------------------------------------
// BUSINESS ANALYTICS — OWNER AND MANAGER ONLY
// --------------------------------------------------

const analyticsRouter = require("./routes/analytics");

app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  analyticsRouter
);

// --------------------------------------------------
// MULTI-BUSINESS PLATFORM SESSION
// --------------------------------------------------

const createBusinessRouter = require("./routes/businesses");

app.use(
  "/api/auth",
  createBusinessRouter({ pool, authenticateToken, createToken, registerIpLimit, registerAccountLimit, authActionIpLimit, authActionAccountLimit })
);

const createBillingRouter = require("./routes/billing");
app.use("/api", createBillingRouter({ pool, authenticateToken }));

// --------------------------------------------------
// CUSTOMER AND SUPPLIER ROUTES
// --------------------------------------------------

const partiesRouter = require("./routes/parties");

app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  partiesRouter
);

// --------------------------------------------------
// CLOUD SALES ROUTES
// --------------------------------------------------

const {
  router: salesRouter,
  initializeSalesTables
} = require("./routes/sales");

app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  salesRouter
);
const {
  router: purchaseRouter,
  initializePurchaseTables
} = require("./routes/purchase");
app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  purchaseRouter
);

// --------------------------------------------------
// CLOUD EXPENSE ROUTES
// --------------------------------------------------

const {
  router: expenseRouter,
  initializeExpenseTables
} = require("./routes/expenses");

app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  expenseRouter
);
// --------------------------------------------------
// STOCK TRANSFER REGISTER
// --------------------------------------------------

const {
  router: transfersRouter,
  initializeTransferTables
} = require("./routes/transfers");

app.use(
  "/api/shops/:shopId",
  authenticateToken,
  requireShopRole(["owner", "manager", "staff"]),
  (req, res, next) => {
    req.shopId = req.params.shopId;
    next();
  },
  transfersRouter
);
// --------------------------------------------------
// SERVER START
// --------------------------------------------------

async function startServer() {
  try {
        // Ensure every product has a permanent buying-cost field.
    await pool.query(`
      ALTER TABLE products
      ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12,2)
      NOT NULL DEFAULT 0
    `);

    // Recover costs from recorded purchase movements where possible.
    await pool.query(`
      UPDATE products p
      SET cost_price = (
        SELECT
          SUM(sm.quantity * sm.unit_cost)
          / NULLIF(SUM(sm.quantity), 0)
        FROM stock_movements sm
        WHERE sm.product_id = p.id
          AND sm.shop_id = p.shop_id
          AND sm.movement_type = 'purchase'
          AND sm.unit_cost IS NOT NULL
      )
      WHERE p.cost_price = 0
        AND EXISTS (
          SELECT 1
          FROM stock_movements sm
          WHERE sm.product_id = p.id
            AND sm.shop_id = p.shop_id
            AND sm.movement_type = 'purchase'
            AND sm.unit_cost IS NOT NULL
        )
    `);
    await initializeSalesTables(pool);
    await initializePurchaseTables(pool);
    await initializeExpenseTables(pool);
    await initializeTransferTables(pool);

    await pool.query(`
      INSERT INTO stock_movements (
        shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes, created_at
      )
      SELECT sa.shop_id, sa.product_id, sa.user_id,
             CASE WHEN sa.physical_quantity > sa.system_quantity
               THEN 'stock_adjustment_in' ELSE 'stock_adjustment_out' END,
             ABS(sa.physical_quantity - sa.system_quantity),
             p.cost_price,
             'Stock adjustment ID: ' || sa.id::text,
             sa.created_at
      FROM stock_adjustments sa
      JOIN products p ON p.id = sa.product_id AND p.shop_id = sa.shop_id
      WHERE sa.physical_quantity <> sa.system_quantity
        AND NOT EXISTS (
          SELECT 1 FROM stock_movements sm
          WHERE sm.shop_id = sa.shop_id AND sm.product_id = sa.product_id
            AND sm.notes = 'Stock adjustment ID: ' || sa.id::text
        )
    `);

    // Reconstruct opening stock for legacy products from current cloud stock
    // minus all movements already recorded. This is a one-time, idempotent
    // opening balance; new products record their opening stock at creation.
    await pool.query(`
      INSERT INTO stock_movements (
        shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes, created_at
      )
      SELECT p.shop_id, p.id, owner.user_id, 'opening_stock',
             GREATEST(
               p.quantity - COALESCE(movement_totals.net_movement, 0),
               0
             ),
             p.cost_price,
             'Opening stock balance ID: ' || p.id::text,
             p.created_at
      FROM products p
      JOIN LATERAL (
        SELECT su.user_id
        FROM shop_users su
        WHERE su.shop_id = p.shop_id AND su.role = 'owner'
        ORDER BY su.created_at ASC
        LIMIT 1
      ) owner ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(SUM(CASE
            WHEN movement_type IN ('purchase','opening_stock','sale_return','sale_void',
              'transfer_return','transfer_cancel','stock_adjustment_in')
            THEN quantity
            WHEN movement_type IN ('sale','transfer','stock_adjustment_out')
            THEN -quantity
            ELSE 0
          END), 0) AS net_movement
        FROM stock_movements
        WHERE shop_id = p.shop_id AND product_id = p.id
      ) movement_totals ON TRUE
      WHERE p.quantity > COALESCE(movement_totals.net_movement, 0)
        AND NOT EXISTS (
          SELECT 1 FROM stock_movements sm
          WHERE sm.shop_id = p.shop_id AND sm.product_id = p.id
            AND sm.movement_type = 'opening_stock'
        )
    `);
    app.listen(PORT, () => {
      console.log(
        `Ambassadors Auto Care API running on port ${PORT}`
      );
    });

  } catch (error) {
    console.error(
      "Failed to initialize sales tables:",
      error.message
    );

    process.exit(1);
  }
}

startServer();

// --------------------------------------------------
// GRACEFUL SHUTDOWN
// --------------------------------------------------

process.on("SIGTERM", async () => {
  console.log("Shutting down API...");

  await pool.end();

  process.exit(0);
});
