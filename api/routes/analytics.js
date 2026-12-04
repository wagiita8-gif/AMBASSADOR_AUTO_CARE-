'use strict';

const express = require('express');
const router = express.Router();

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

router.get('/analytics/summary', async (req, res) => {
  const pool = req.app.locals.pool;
  const shopId = req.shopId;

  const from = req.query.from || null;
  const to = req.query.to || null;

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

  const startDate = from || new Date().toISOString().slice(0, 10);
  const endDate = to || startDate;

  try {
    // SALES TOTALS: one row per sale, no duplicated totals.
    const salesResult = await pool.query(
      `SELECT
         COUNT(*)::int AS sale_count,
         COALESCE(SUM(total), 0) AS revenue,
         COALESCE(SUM(paid), 0) AS collected,
         COALESCE(SUM(balance), 0) AS outstanding
       FROM sales
       WHERE shop_id = $1
         AND created_at >= $2::date
         AND created_at < $3::date + INTERVAL '1 day'`,
      [shopId, startDate, endDate]
    );


    // ITEM COST AND GROSS PROFIT AFTER DISCOUNTS AND RETURNS.
    const profitResult = await pool.query(
      `WITH returned AS (
         SELECT
           sri.sale_item_id,
           COALESCE(SUM(sri.quantity), 0) AS returned_quantity,
           COALESCE(
             SUM(
               CASE
                 WHEN sri.item_condition = 'resalable'
                 THEN sri.quantity
                 ELSE 0
               END
             ), 0
           ) AS resalable_quantity,
           COALESCE(SUM(sri.line_total), 0) AS returned_value
         FROM sale_return_items sri
         JOIN sale_returns sr ON sr.id = sri.return_id
         WHERE sr.shop_id = $1
         GROUP BY sri.sale_item_id
       ),
       sale_lines AS (
         SELECT
           si.unit_cost,
           si.quantity,
           si.line_total,
           s.subtotal,
           s.discount,
           COALESCE(r.resalable_quantity, 0) AS resalable_quantity,
           COALESCE(r.returned_value, 0) AS returned_value
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN returned r ON r.sale_item_id = si.id
         WHERE s.shop_id = $1
           AND s.created_at >= $2::date
           AND s.created_at < $3::date + INTERVAL '1 day'
       )
       SELECT
         COALESCE(SUM(
           CASE
             WHEN unit_cost > 0
             THEN unit_cost * (quantity - resalable_quantity)
             ELSE 0
           END
         ), 0) AS known_cost,

         COALESCE(SUM(
           CASE
             WHEN unit_cost > 0
             THEN
               line_total
               - CASE
                   WHEN subtotal > 0
                   THEN discount * (line_total / subtotal)
                   ELSE 0
                 END
               - returned_value
               - (unit_cost * (quantity - resalable_quantity))
             ELSE 0
           END
         ), 0) AS known_gross_profit,

         COUNT(*) FILTER (
           WHERE unit_cost IS NULL OR unit_cost <= 0
         )::int AS items_without_cost

       FROM sale_lines`,
      [shopId, startDate, endDate]
    );
    // EXPENSES: exclude voided records.
    const expensesResult = await pool.query(
      `SELECT
         COUNT(*)::int AS expense_count,
         COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE shop_id = $1
         AND status = 'active'
         AND expense_date >= $2::date
         AND expense_date < $3::date + INTERVAL '1 day'`,
      [shopId, startDate, endDate]
    );

    // CURRENT INVENTORY.
    const inventoryResult = await pool.query(
      `SELECT
         COUNT(*)::int AS product_count,
         COALESCE(SUM(quantity), 0) AS units_in_stock
       FROM products
       WHERE shop_id = $1`,
      [shopId]
    );

    // STAFF PERFORMANCE.
    const staffResult = await pool.query(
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
        AND s.created_at >= $2::date
        AND s.created_at < $3::date + INTERVAL '1 day'
       WHERE su.shop_id = $1
       GROUP BY u.id, u.email, su.role
       ORDER BY revenue DESC`,
      [shopId, startDate, endDate]
    );

    // CUSTOMER CREDIT.
    const creditResult = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE balance > 0
         )::int AS sales_with_balance,
         COALESCE(SUM(balance), 0) AS outstanding_credit
       FROM sales
       WHERE shop_id = $1
         AND balance > 0`,
      [shopId]
    );

    // SUPPLIER PURCHASE BALANCES.
    const supplierResult = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE balance > 0
         )::int AS unpaid_invoices,
         COALESCE(SUM(balance), 0) AS outstanding_balance
       FROM purchases
       WHERE shop_id = $1`,
      [shopId]
    );

    // BEST SELLING PRODUCTS.
    const bestSellers = await pool.query(
      `SELECT
         si.product_name AS name,
         si.sku,
         COALESCE(SUM(si.quantity), 0) AS units_sold,
         COALESCE(SUM(si.line_total), 0) AS sales_value
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.shop_id = $1
         AND s.created_at >= $2::date
         AND s.created_at < $3::date + INTERVAL '1 day'
       GROUP BY si.product_name, si.sku
       ORDER BY units_sold DESC
       LIMIT 10`,
      [shopId, startDate, endDate]
    );
    // DAILY SALES TREND
    const dailyTrendResult = await pool.query(
      `SELECT
         TO_CHAR(created_at::date, 'YYYY-MM-DD') AS date,
         COUNT(*)::int AS transactions,
         COALESCE(SUM(total), 0) AS revenue
       FROM sales
       WHERE shop_id = $1
         AND created_at >= $2::date
         AND created_at < $3::date + INTERVAL '1 day'
       GROUP BY created_at::date
       ORDER BY created_at::date ASC`,
      [shopId, startDate, endDate]
    );

    // PAYMENT METHOD BREAKDOWN
    const paymentBreakdownResult = await pool.query(
      `SELECT
         LOWER(payment_method) AS method,
         COUNT(*)::int AS transactions,
         COALESCE(SUM(paid), 0) AS collected
       FROM sales
       WHERE shop_id = $1
         AND created_at >= $2::date
         AND created_at < $3::date + INTERVAL '1 day'
       GROUP BY LOWER(payment_method)
       ORDER BY collected DESC`,
      [shopId, startDate, endDate]
    );

    // CURRENT STOCK VALUE AT RECORDED BUYING COST
    const stockValueResult = await pool.query(
      `SELECT
         COALESCE(SUM(quantity * cost_price), 0) AS stock_cost_value,
         COUNT(*) FILTER (
           WHERE quantity <= 0
         )::int AS out_of_stock
       FROM products
       WHERE shop_id = $1`,
      [shopId]
    );

    // EXPENSES BY CATEGORY
    const expenseBreakdownResult = await pool.query(
      `SELECT
         category,
         COALESCE(SUM(amount), 0) AS amount,
         COUNT(*)::int AS entries
       FROM expenses
       WHERE shop_id = $1
         AND status = 'active'
         AND expense_date >= $2::date
         AND expense_date < $3::date + INTERVAL '1 day'
       GROUP BY category
       ORDER BY amount DESC`,
      [shopId, startDate, endDate]
    );
    const sales = salesResult.rows[0];
    const profit = profitResult.rows[0];
    const expenses = expensesResult.rows[0];

    const grossProfit = Number(profit.known_gross_profit);
    const totalExpenses = Number(expenses.total_expenses);

    return res.json({
      period: {
        from: startDate,
        to: endDate
      },

      sales,

      profit: {
        knownCost: profit.known_cost,
        knownGrossProfit: profit.known_gross_profit,
        itemsWithoutCost: profit.items_without_cost,
        expenses: expenses.total_expenses,
        expenseCount: expenses.expense_count,
        estimatedNetProfit:
          Number(profit.items_without_cost) === 0
            ? grossProfit - totalExpenses
            : null,
        note:
          Number(profit.items_without_cost) > 0
            ? 'Net profit unavailable because some sold items have unknown costs.'
            : 'Net profit is estimated from recorded item costs and active expenses.'
      },

      inventory: inventoryResult.rows[0],
            stockValue: stockValueResult.rows[0],
      dailyTrend: dailyTrendResult.rows,
      paymentBreakdown: paymentBreakdownResult.rows,
      expenseBreakdown: expenseBreakdownResult.rows,
      staff: staffResult.rows,
      customerCredit: creditResult.rows[0],
      supplierBalances: supplierResult.rows[0],
      bestSellers: bestSellers.rows
    });

  } catch (error) {
    console.error(
      'Analytics summary failed:',
      error.message,
      error.code
    );

    return res.status(500).json({
      error: 'Could not generate business analytics.'
    });
  }
});

module.exports = router;



