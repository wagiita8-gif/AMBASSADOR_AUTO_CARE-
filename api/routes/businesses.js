const express = require("express");

module.exports = function createBusinessRouter({ pool, authenticateToken }) {
  const router = express.Router();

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
