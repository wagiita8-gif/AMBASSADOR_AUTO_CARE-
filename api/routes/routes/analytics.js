'use strict';

const express = require('express');
const router = express.Router();

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

router.get('/analytics/summary', async (req, res) => {
  const pool = req.app.locals.pool;
  const shopId = req.shopId;

  const from = req.query.from;
  const to = req.query.to;

  if (
    (from && !DATE_PATTERN.test(from)) ||
    (to && !DATE_PATTERN.test(to))
  ) {
    return res.status(400).json({
      error: 'Dates must use YYYY-MM-DD format.'
    });
  }

  if (from && to && from > to) {
    return res.status(400).json({
      error: 'Start date cannot be after end date.'
    });
  }

  try {
    const dateFilter = `
      AND s.created_at >= COALESCE($2::date, CURRENT_DATE)
      AND s.created_at < COALESCE($3::date + INTERVAL '1 day',
                                  CURRENT_DATE + INTERVAL '1 day')
    `;

    const [
      salesResult,
      productsResult,
      staffResult,
      creditResult,
      supplierResult
    ] = await Promise.all([

      // SALES AND GROSS PROFIT
      pool.query(
        `SELECT
           COUNT(*)::int AS sale_count,
           COALESCE(SUM(s.total), 0) AS revenue,
           COALESCE(SUM(s.paid), 0) AS collected,
           COALESCE(SUM(s.balance), 0) AS outstanding,
           COALESCE(SUM(
             CASE
               WHEN si.unit_cost > 0
               THEN si.unit_cost * si.quantity
               ELSE 0
             END
           ), 0) AS known_cost,
           COALESCE(SUM(
             CASE
               WHEN si.unit_cost > 0
               THEN (si.unit_price - si.unit_cost) * si.quantity
               ELSE 0
             END
           ), 0) AS known_gross_profit,
           COUNT(*) FILTER (
             WHERE si.unit_cost <= 0
           )::int AS items_without_cost
         FROM sales s
         LEFT JOIN sale_items si ON si.sale_id = s.id
         WHERE s.shop_id = $1
           ${dateFilter}`,
        [shopId, from || null, to || null]
      ),

      // CURRENT STOCK
      pool.query(
        `SELECT
           COUNT(*)::int AS product_count,
           COALESCE(SUM(p.quantity), 0) AS units_in_stock,
           COUNT(*) FILTER (
             WHERE p.quantity <= COALESCE(p.reorder_level, 0)
           )::int AS low_stock
         FROM products p
         WHERE p.shop_id = $1`,
        [shopId]
      ),

      // STAFF SALES PERFORMANCE
      pool.query(
        `SELECT
           u.email,
           su.role,
           COUNT(s.id)::int AS sale_count,
           COALESCE(SUM(s.total), 0) AS revenue
         FROM shop_users su
         JOIN users u ON u.id = su.user_id
         LEFT JOIN sales s
           ON s.user_id = u.id
          AND s.shop_id = su.shop_id
          AND s.created_at >= COALESCE($2::date, CURRENT_DATE)
          AND s.created_at < COALESCE(
            $3::date + INTERVAL '1 day',
            CURRENT_DATE + INTERVAL '1 day'
          )
         WHERE su.shop_id = $1
         GROUP BY u.id, u.email, su.role
         ORDER BY revenue DESC`,
        [shopId, from || null, to || null]
      ),

      // CUSTOMER CREDIT
      pool.query(
        `SELECT
           COUNT(*) FILTER (
             WHERE balance > 0
           )::int AS customers_with_balance,
           COALESCE(SUM(balance), 0) AS outstanding_credit
         FROM sales
         WHERE shop_id = $1
           AND balance > 0`,
        [shopId]
      ),

      // SUPPLIER BALANCES
      pool.query(
        `SELECT
           COUNT(*) FILTER (
             WHERE p.balance > 0
           )::int AS unpaid_invoices,
           COALESCE(SUM(p.balance), 0) AS outstanding_balance
         FROM purchases p
         WHERE p.shop_id = $1`,
        [shopId]
      )
    ]);

    // BEST SELLING PRODUCTS
    const bestSellers = await pool.query(
      `SELECT
         si.product_name AS name,
         si.sku,
         SUM(si.quantity) AS units_sold,
         SUM(si.line_total) AS sales_value
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.shop_id = $1
         ${dateFilter}
       GROUP BY si.product_name, si.sku
       ORDER BY units_sold DESC
       LIMIT 10`,
      [shopId, from || null, to || null]
    );

    return res.json({
      period: {
        from: from || new Date().toISOString().slice(0, 10),
        to: to || new Date().toISOString().slice(0, 10)
      },
      sales: salesResult.rows[0],
      inventory: productsResult.rows[0],
      staff: staffResult.rows,
      customerCredit: creditResult.rows[0],
      supplierBalances: supplierResult.rows[0],
      bestSellers: bestSellers.rows
    });

  } catch (error) {
    console.error('Analytics summary failed:', error.message);

    return res.status(500).json({
      error: 'Could not generate business analytics.'
    });
  }
});

module.exports = router;
