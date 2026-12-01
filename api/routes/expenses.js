'use strict';

const express = require('express');
const { randomUUID } = require('crypto');

const router = express.Router();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
  function normalizePaymentMethod(value) {
  if (typeof value !== 'string') return null;

  const key = value.trim().toLowerCase().replace(/[\s_-]/g, '');

  const methods = {
    cash: 'cash',
    mpesa: 'mpesa',
    card: 'card',
    bank: 'bank',
    other: 'other'
  };

  return methods[key] || null;
  }
}

// --------------------------------------------------
// DATABASE INITIALIZATION
// --------------------------------------------------

async function initializeExpenseTables(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS expenses (
      id UUID PRIMARY KEY,
      shop_id UUID NOT NULL,
      created_by UUID NOT NULL,
      type VARCHAR(20) NOT NULL
        CHECK (type IN ('Expense', 'Charge')),
      category VARCHAR(80) NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      method VARCHAR(40) NOT NULL,
      expense_date DATE,
      status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'voided')),
      request_id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      voided_at TIMESTAMPTZ,
      voided_by UUID,
      CONSTRAINT expenses_shop_request_unique
        UNIQUE (shop_id, request_id)
    );

    ALTER TABLE expenses
      ADD COLUMN IF NOT EXISTS expense_date DATE;

    ALTER TABLE expenses
      ADD COLUMN IF NOT EXISTS status VARCHAR(20);

    UPDATE expenses
    SET status = 'active'
    WHERE status IS NULL;

    ALTER TABLE expenses
      ALTER COLUMN status SET DEFAULT 'active';

    ALTER TABLE expenses
      ALTER COLUMN status SET NOT NULL;

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'expenses'
          AND column_name = 'date'
      ) THEN
        EXECUTE '
          UPDATE expenses
          SET expense_date = "date"::date
          WHERE expense_date IS NULL
        ';
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'expenses'
          AND column_name = 'created_at'
      ) THEN
        EXECUTE '
          UPDATE expenses
          SET expense_date = created_at::date
          WHERE expense_date IS NULL
        ';
      END IF;

      UPDATE expenses
      SET expense_date = CURRENT_DATE
      WHERE expense_date IS NULL;
    END $$;

    ALTER TABLE expenses
      ALTER COLUMN expense_date SET NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_expenses_shop_date
      ON expenses(shop_id, expense_date DESC);

    CREATE INDEX IF NOT EXISTS idx_expenses_shop_status
      ON expenses(shop_id, status);
  `);
}

// --------------------------------------------------
// GET EXPENSE HISTORY
// --------------------------------------------------

router.get('/expenses', async (req, res) => {
  try {
    const result = await req.app.locals.pool.query(
      `SELECT
         id,
         type,
         category,
         description,
         amount,
         method,
         expense_date AS date,
         status,
         created_by,
         created_at,
         voided_at AS "voidedAt"
       FROM expenses
       WHERE shop_id = $1
       ORDER BY expense_date DESC, created_at DESC`,
      [req.shopId]
    );

    return res.json({
      expenses: result.rows
    });

  } catch (error) {
    console.error('Expense history failed:', error.message);

    return res.status(500).json({
      error: 'Could not load expenses.'
    });
  }
});

// --------------------------------------------------
// RECORD EXPENSE OR CHARGE
// --------------------------------------------------

router.post('/expenses', async (req, res) => {
  const {
    requestId,
    type,
    category,
    description = '',
    amount,
    method,
    date
  } = req.body || {};

  const numericAmount = Number(amount);
  const normalizedMethod = normalizePaymentMethod(method);

  if (
    typeof requestId !== 'string' ||
    !UUID_PATTERN.test(requestId) ||
    !['Expense', 'Charge'].includes(type) ||
    typeof category !== 'string' ||
    !category.trim() ||
    category.trim().length > 80 ||
    typeof description !== 'string' ||
    description.length > 1000 ||
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    Math.round(numericAmount * 100) !== numericAmount * 100 ||
    !normalizedMethod ||
    !isValidDate(date)
  ) {
    return res.status(400).json({
      error: 'Invalid expense details.'
    });
  }

  try {
    const expenseId = randomUUID();

    const result = await req.app.locals.pool.query(
      `INSERT INTO expenses (
         id,
         shop_id,
         created_by,
         type,
         category,
         description,
         amount,
         method,
         expense_date,
         request_id
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (shop_id, request_id)
       DO NOTHING
       RETURNING
         id,
         type,
         category,
         description,
         amount,
         method,
         expense_date AS date,
         status,
         created_at`,
      [
        expenseId,
        req.shopId,
        req.user.userId,
        type,
        category.trim(),
        description.trim(),
        numericAmount,
        normalizedMethod,
        date,
        requestId
      ]
    );

    if (!result.rows.length) {
      const existing = await req.app.locals.pool.query(
        `SELECT
           id,
           type,
           category,
           description,
           amount,
           method,
           expense_date AS date,
           status,
           created_at
         FROM expenses
         WHERE shop_id = $1
           AND request_id = $2`,
        [req.shopId, requestId]
      );

      return res.status(200).json({
        message: 'Expense was already recorded.',
        alreadyProcessed: true,
        expense: existing.rows[0]
      });
    }

    return res.status(201).json({
      message: 'Expense recorded successfully.',
      expense: result.rows[0]
    });

  } catch (error) {
    console.error('Expense recording failed:', error.message);

    return res.status(500).json({
      error: 'Could not record expense.'
    });
  }
});

// --------------------------------------------------
// VOID EXPENSE
// Owner and manager only
// --------------------------------------------------

router.patch('/expenses/:expenseId/void', async (req, res) => {
  if (!['owner', 'manager'].includes(req.shopRole)) {
    return res.status(403).json({
      error: 'Only the owner or manager can void expenses.'
    });
  }

  const { expenseId } = req.params;

  if (!UUID_PATTERN.test(expenseId)) {
    return res.status(400).json({
      error: 'Invalid expense ID.'
    });
  }

  try {
    const result = await req.app.locals.pool.query(
      `UPDATE expenses
       SET status = 'voided',
           voided_at = NOW(),
           voided_by = $1
       WHERE id = $2
         AND shop_id = $3
         AND status = 'active'
       RETURNING id, status, voided_at AS "voidedAt"`,
      [req.user.userId, expenseId, req.shopId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: 'Active expense not found.'
      });
    }

    return res.json({
      message: 'Expense voided successfully.',
      expense: result.rows[0]
    });

  } catch (error) {
    console.error('Expense void failed:', error.message);

    return res.status(500).json({
      error: 'Could not void expense.'
    });
  }
});

module.exports = {
  router,
  initializeExpenseTables
};
