'use strict';

const express = require('express');
const { randomUUID } = require('crypto');

const router = express.Router();

const DESTINATION_SHOP = 'Balozi Auto Care';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// --------------------------------------------------
// VALIDATION
// --------------------------------------------------

function isValidDateOnly(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

// --------------------------------------------------
// DATABASE INITIALIZATION
// --------------------------------------------------

async function initializeTransferTables(pool) {
  // Expand the existing movement enum/check rules before writing transfer,
  // opening-balance or stock-count movement types.
  await pool.query(`
    ALTER TABLE stock_movements
      DROP CONSTRAINT IF EXISTS purchase_cost_required,
      DROP CONSTRAINT IF EXISTS sale_price_required,
      DROP CONSTRAINT IF EXISTS stock_movements_check,
      DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;

    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_movement_type_check
      CHECK (movement_type IN (
        'purchase', 'sale', 'sale_void', 'sale_return',
        'transfer', 'transfer_return', 'transfer_cancel',
        'stock_adjustment_in', 'stock_adjustment_out', 'opening_stock'
      ));

    ALTER TABLE stock_movements
      ADD CONSTRAINT purchase_cost_required CHECK (
        (movement_type = 'purchase' AND unit_cost IS NOT NULL AND unit_cost > 0)
        OR (movement_type IN ('sale', 'sale_void', 'sale_return') AND unit_cost IS NULL)
        OR (movement_type IN (
          'transfer', 'transfer_return', 'transfer_cancel',
          'stock_adjustment_in', 'stock_adjustment_out', 'opening_stock'
        ) AND unit_cost IS NOT NULL AND unit_cost >= 0)
      );

    ALTER TABLE stock_movements
      ADD CONSTRAINT sale_price_required CHECK (
        (movement_type IN ('sale', 'sale_void', 'sale_return')
          AND unit_price IS NOT NULL AND unit_price > 0)
        OR (movement_type = 'purchase' AND unit_price IS NULL)
        OR (movement_type IN (
          'transfer', 'transfer_return', 'transfer_cancel',
          'stock_adjustment_in', 'stock_adjustment_out', 'opening_stock'
        ) AND unit_price IS NULL)
      );

    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_check CHECK (
        (movement_type = 'purchase'
          AND supplier_name IS NOT NULL AND TRIM(supplier_name) <> '')
        OR (movement_type IN ('sale', 'sale_void', 'sale_return')
          AND supplier_name IS NULL)
        OR (movement_type IN (
          'transfer', 'transfer_return', 'transfer_cancel',
          'stock_adjustment_in', 'stock_adjustment_out', 'opening_stock'
        ) AND supplier_name IS NULL)
      );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stock_transfers (
      id UUID PRIMARY KEY,
      shop_id UUID NOT NULL REFERENCES shops(id),
      request_id UUID NOT NULL,
      destination_shop_name VARCHAR(150) NOT NULL,
      transfer_date DATE NOT NULL,
      transferred_by VARCHAR(150) NOT NULL,
      created_by UUID NOT NULL,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (shop_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS stock_transfer_items (
      id UUID PRIMARY KEY,
      transfer_id UUID NOT NULL
        REFERENCES stock_transfers(id) ON DELETE CASCADE,
      shop_id UUID NOT NULL REFERENCES shops(id),
      product_id UUID NOT NULL REFERENCES products(id),
      product_name VARCHAR(200) NOT NULL,
      sku VARCHAR(100),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
      unit_selling_price NUMERIC(12,2) NOT NULL
        CHECK (unit_selling_price > 0),
      UNIQUE (transfer_id, product_id)
    );

    CREATE INDEX IF NOT EXISTS idx_stock_transfers_shop_date
      ON stock_transfers(shop_id, transfer_date DESC);

    CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer
      ON stock_transfer_items(transfer_id);
  `);


    await pool.query(`
    ALTER TABLE stock_transfers
      ADD COLUMN IF NOT EXISTS canceled_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS canceled_by UUID,
      ADD COLUMN IF NOT EXISTS cancellation_reason TEXT
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stock_transfer_returns (
      id UUID PRIMARY KEY,
      transfer_id UUID NOT NULL REFERENCES stock_transfers(id),
      shop_id UUID NOT NULL REFERENCES shops(id),
      return_date DATE NOT NULL DEFAULT CURRENT_DATE,
      returned_by VARCHAR(150) NOT NULL,
      created_by UUID NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS stock_transfer_return_items (
      id UUID PRIMARY KEY,
      return_id UUID NOT NULL
        REFERENCES stock_transfer_returns(id),
      transfer_id UUID NOT NULL
        REFERENCES stock_transfers(id),
      shop_id UUID NOT NULL REFERENCES shops(id),
      product_id UUID NOT NULL REFERENCES products(id),
      product_name VARCHAR(200) NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0)
    );

    CREATE INDEX IF NOT EXISTS idx_transfer_returns_transfer
      ON stock_transfer_returns(transfer_id);

    CREATE INDEX IF NOT EXISTS idx_transfer_return_items_transfer
      ON stock_transfer_return_items(transfer_id, product_id);
  `);

  await pool.query(`
    INSERT INTO stock_movements (
      shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes, created_at
    )
    SELECT i.shop_id, i.product_id, st.created_by, 'transfer', i.quantity,
           i.unit_cost, 'Transfer ID: ' || st.id::text, st.created_at
    FROM stock_transfer_items i
    JOIN stock_transfers st ON st.id = i.transfer_id
    WHERE NOT EXISTS (
      SELECT 1 FROM stock_movements sm
      WHERE sm.shop_id = i.shop_id AND sm.product_id = i.product_id
        AND sm.movement_type = 'transfer'
        AND sm.notes = 'Transfer ID: ' || st.id::text
    );

    INSERT INTO stock_movements (
      shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes, created_at
    )
    SELECT ri.shop_id, ri.product_id, r.created_by, 'transfer_return', ri.quantity,
           i.unit_cost, 'Transfer return item: ' || ri.id::text, r.created_at
    FROM stock_transfer_return_items ri
    JOIN stock_transfer_returns r ON r.id = ri.return_id
    JOIN stock_transfer_items i
      ON i.transfer_id = ri.transfer_id AND i.product_id = ri.product_id
    WHERE NOT EXISTS (
      SELECT 1 FROM stock_movements sm
      WHERE sm.shop_id = ri.shop_id AND sm.product_id = ri.product_id
        AND sm.movement_type = 'transfer_return'
        AND sm.notes = 'Transfer return item: ' || ri.id::text
    );

    INSERT INTO stock_movements (
      shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes, created_at
    )
    SELECT i.shop_id, i.product_id, st.canceled_by, 'transfer_cancel',
           GREATEST(i.quantity - COALESCE((
             SELECT SUM(ri.quantity)
             FROM stock_transfer_return_items ri
             WHERE ri.transfer_id = i.transfer_id AND ri.product_id = i.product_id
           ), 0), 0),
           i.unit_cost, 'Transfer cancellation item: ' || i.id::text, st.canceled_at
    FROM stock_transfer_items i
    JOIN stock_transfers st ON st.id = i.transfer_id
    WHERE st.canceled_at IS NOT NULL
      AND i.quantity > COALESCE((
        SELECT SUM(ri.quantity)
        FROM stock_transfer_return_items ri
        WHERE ri.transfer_id = i.transfer_id AND ri.product_id = i.product_id
      ), 0)
      AND NOT EXISTS (
        SELECT 1 FROM stock_movements sm
        WHERE sm.shop_id = i.shop_id AND sm.product_id = i.product_id
          AND sm.movement_type = 'transfer_cancel'
          AND sm.notes = 'Transfer cancellation item: ' || i.id::text
      );
  `);
}

// --------------------------------------------------
// GET TRANSFER REGISTER
// --------------------------------------------------

router.get('/transfers', async (req, res) => {
  try {
    const result = await req.app.locals.pool.query(
      `SELECT
         t.id,
         t.destination_shop_name,
         t.transfer_date,
         t.transferred_by,
         t.notes,
         t.created_at,
         t.canceled_at,
         t.canceled_by,
         t.cancellation_reason,
         COALESCE(
           json_agg(
               json_build_object(
               'productId', i.product_id,
               'productName', i.product_name,
               'sku', i.sku,
               'quantity', i.quantity,
               'unitCost', i.unit_cost,
               'unitSellingPrice', i.unit_selling_price,
               'buyingTotal', i.quantity * i.unit_cost,
               'returnedQuantity', COALESCE((
                 SELECT SUM(ri.quantity)
                 FROM stock_transfer_return_items ri
                 WHERE ri.transfer_id = t.id
                   AND ri.product_id = i.product_id
               ), 0)
             )
           ) FILTER (WHERE i.id IS NOT NULL),
           '[]'
         ) AS items,
         COALESCE((
           SELECT json_agg(
             json_build_object(
               'id', r.id,
               'returnDate', r.return_date,
               'returnedBy', r.returned_by,
               'reason', r.reason,
               'items', (
                 SELECT COALESCE(
                   json_agg(
                     json_build_object(
                       'productName', ri.product_name,
                       'quantity', ri.quantity
                     )
                   ),
                   '[]'
                 )
                 FROM stock_transfer_return_items ri
                 WHERE ri.return_id = r.id
               )
             )
             ORDER BY r.created_at DESC
           )
           FROM stock_transfer_returns r
           WHERE r.transfer_id = t.id
         ), '[]') AS returns
       FROM stock_transfers t
       LEFT JOIN stock_transfer_items i
         ON i.transfer_id = t.id
       WHERE t.shop_id = $1
       GROUP BY t.id
       ORDER BY t.transfer_date DESC, t.created_at DESC`,
      [req.shopId]
    );

    return res.json({
      transfers: result.rows
    });

  } catch (error) {
    console.error('Transfer history error:', error.message);

    return res.status(500).json({
      error: 'Could not load transfer register'
    });
  }
});
             
// --------------------------------------------------
// RECORD A RETURN FROM BALOZI
// --------------------------------------------------

router.post('/transfers/:transferId/returns', async (req, res) => {
  const { transferId } = req.params;
  const {
    returnedBy,
    returnDate,
    reason,
    items
  } = req.body;

  if (!['owner', 'manager'].includes(req.shopRole)) {
    return res.status(403).json({
      error: 'Only the owner or manager can record a return'
    });
  }

  if (
    !UUID_PATTERN.test(transferId) ||
    typeof returnedBy !== 'string' ||
    !returnedBy.trim() ||
    returnedBy.trim().length > 150 ||
    !isValidDateOnly(returnDate) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.trim().length > 500 ||
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 100
  ) {
    return res.status(400).json({
      error: 'Invalid return details'
    });
  }

  const seenProducts = new Set();

  for (const item of items) {
    if (
      !item ||
      typeof item.productId !== 'string' ||
      !UUID_PATTERN.test(item.productId) ||
      seenProducts.has(item.productId) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity <= 0
    ) {
      return res.status(400).json({
        error: 'Check each returned product and quantity'
      });
    }

    seenProducts.add(item.productId);
  }

  let client;
  let transactionStarted = false;

  try {
    client = await req.app.locals.pool.connect();

    await client.query('BEGIN');
    transactionStarted = true;

    const transferResult = await client.query(
      `SELECT id, canceled_at
       FROM stock_transfers
       WHERE id = $1 AND shop_id = $2
       FOR UPDATE`,
      [transferId, req.shopId]
    );

    if (transferResult.rows.length === 0) {
      const error = new Error('Transfer not found');
      error.status = 404;
      throw error;
    }

    if (transferResult.rows[0].canceled_at) {
      const error = new Error(
        'A canceled transfer cannot receive returns'
      );
      error.status = 409;
      throw error;
    }

    const originalResult = await client.query(
      `SELECT
         i.product_id,
         i.product_name,
         i.quantity,
         COALESCE((
           SELECT SUM(ri.quantity)
           FROM stock_transfer_return_items ri
           WHERE ri.transfer_id = i.transfer_id
             AND ri.product_id = i.product_id
         ), 0) AS returned_quantity
       FROM stock_transfer_items i
       WHERE i.transfer_id = $1
         AND i.shop_id = $2
       ORDER BY i.product_id`,
      [transferId, req.shopId]
    );

    const originalItems = new Map(
      originalResult.rows.map(item => [
        item.product_id,
        item
      ])
    );

    if (originalItems.size === 0) {
      const error = new Error('Transfer has no items');
      error.status = 409;
      throw error;
    }

    for (const item of items) {
      const original = originalItems.get(item.productId);

      if (!original) {
        const error = new Error(
          'A returned product was not part of this transfer'
        );
        error.status = 400;
        throw error;
      }

      const remaining =
        Number(original.quantity) -
        Number(original.returned_quantity);

      if (item.quantity > remaining) {
        const error = new Error(
          `Return quantity exceeds the remaining quantity for ${original.product_name}`
        );
        error.status = 409;
        throw error;
      }
    }

    const returnId = randomUUID();

    await client.query(
      `INSERT INTO stock_transfer_returns (
         id,
         transfer_id,
         shop_id,
         return_date,
         returned_by,
         created_by,
         reason
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        returnId,
        transferId,
        req.shopId,
        returnDate,
        returnedBy.trim(),
        req.user.userId,
        reason.trim()
      ]
    );

    for (const item of items) {
      const original = originalItems.get(item.productId);
      const returnItemId = randomUUID();

      await client.query(
        `INSERT INTO stock_transfer_return_items (
           id,
           return_id,
           transfer_id,
           shop_id,
           product_id,
           product_name,
           quantity
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          returnItemId,
          returnId,
          transferId,
          req.shopId,
          item.productId,
          original.product_name,
          item.quantity
        ]
      );

      const restored = await client.query(
        `UPDATE products
         SET quantity = quantity + $1
         WHERE id = $2 AND shop_id = $3
         RETURNING id`,
        [item.quantity, item.productId, req.shopId]
      );

      if (restored.rows.length !== 1) {
        const error = new Error(
          'A returned product no longer exists. No changes were saved.'
        );
        error.status = 409;
        throw error;
      }

      await client.query(
        `INSERT INTO stock_movements (
          shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes
        )
        SELECT $1, $2, $3, 'transfer_return', $4, i.unit_cost, $5
        FROM stock_transfer_items i
        WHERE i.transfer_id = $6 AND i.product_id = $2 AND i.shop_id = $1`,
        [req.shopId, item.productId, req.user.userId, item.quantity,
          `Transfer return item: ${returnItemId}`, transferId]
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;

    return res.status(201).json({
      message: 'Return recorded and source stock restored',
      returnId,
      transferId
    });

  } catch (error) {
    if (client && transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          'Transfer return rollback failed:',
          rollbackError.message
        );
      }
    }

    console.error('Transfer return error:', error.message);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : 'Could not record transfer return'
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

// --------------------------------------------------
// CANCEL A TRANSFER AND RESTORE SOURCE STOCK
// --------------------------------------------------

router.patch('/transfers/:transferId/cancel', async (req, res) => {
  const { transferId } = req.params;
  const { reason } = req.body;

  if (!['owner', 'manager'].includes(req.shopRole)) {
    return res.status(403).json({
      error: 'Only the owner or manager can cancel a transfer'
    });
  }

  if (
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.trim().length > 500
  ) {
    return res.status(400).json({
      error: 'Enter a cancellation reason (maximum 500 characters)'
    });
  }

  let client;
  let transactionStarted = false;

  try {
    client = await req.app.locals.pool.connect();

    await client.query('BEGIN');
    transactionStarted = true;

    const transferResult = await client.query(
      `SELECT id, canceled_at
       FROM stock_transfers
       WHERE id = $1 AND shop_id = $2
       FOR UPDATE`,
      [transferId, req.shopId]
    );

    if (transferResult.rows.length === 0) {
      const error = new Error('Transfer not found');
      error.status = 404;
      throw error;
    }

    if (transferResult.rows[0].canceled_at) {
      const error = new Error('This transfer has already been canceled');
      error.status = 409;
      throw error;
    }

    const itemsResult = await client.query(
      `SELECT i.id AS transfer_item_id, i.product_id, i.quantity, i.unit_cost,
              GREATEST(i.quantity - COALESCE((
                SELECT SUM(ri.quantity)
                FROM stock_transfer_return_items ri
                WHERE ri.transfer_id = i.transfer_id
                  AND ri.product_id = i.product_id
                  AND ri.shop_id = i.shop_id
              ), 0), 0) AS outstanding_quantity
       FROM stock_transfer_items i
       WHERE i.transfer_id = $1 AND i.shop_id = $2
       ORDER BY i.product_id`,
      [transferId, req.shopId]
    );

    if (itemsResult.rows.length === 0) {
      const error = new Error('Transfer has no items to reverse');
      error.status = 409;
      throw error;
    }

    for (const item of itemsResult.rows) {
      const outstanding = Number(item.outstanding_quantity || 0);
      if (outstanding <= 0) continue;
      const restored = await client.query(
        `UPDATE products
         SET quantity = quantity + $1
         WHERE id = $2 AND shop_id = $3
         RETURNING id`,
        [outstanding, item.product_id, req.shopId]
      );

      if (restored.rows.length !== 1) {
        const error = new Error(
          'A product from this transfer no longer exists. No changes were saved.'
        );
        error.status = 409;
        throw error;
      }

      await client.query(
        `INSERT INTO stock_movements (
          shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes
        ) VALUES ($1, $2, $3, 'transfer_cancel', $4, $5, $6)`,
        [req.shopId, item.product_id, req.user.userId, outstanding,
          Number(item.unit_cost || 0), `Transfer cancellation item: ${item.transfer_item_id}`]
      );
    }

    await client.query(
      `UPDATE stock_transfers
       SET canceled_at = NOW(),
           canceled_by = $1,
           cancellation_reason = $2
       WHERE id = $3 AND shop_id = $4`,
      [req.user.userId, reason.trim(), transferId, req.shopId]
    );

    await client.query('COMMIT');
    transactionStarted = false;

    return res.status(200).json({
      message: 'Transfer canceled and source stock restored',
      transferId
    });

  } catch (error) {
    if (client && transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          'Transfer cancellation rollback failed:',
          rollbackError.message
        );
      }
    }

    console.error('Transfer cancellation error:', error.message);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : 'Could not cancel transfer'
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});
// --------------------------------------------------
// RECORD MULTI-PRODUCT TRANSFER
// --------------------------------------------------

router.post('/transfers', async (req, res) => {
  const {
    requestId,
    transferDate,
    transferredBy,
    items,
    notes = ''
  } = req.body;

  if (
    typeof requestId !== 'string' ||
    !UUID_PATTERN.test(requestId) ||
    !isValidDateOnly(transferDate) ||
    typeof transferredBy !== 'string' ||
    !transferredBy.trim() ||
    transferredBy.trim().length > 150 ||
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 100 ||
    typeof notes !== 'string' ||
    notes.length > 2000
  ) {
    return res.status(400).json({
      error: 'Invalid transfer details'
    });
  }

  const seenProducts = new Set();

  for (const item of items) {
    if (
      !item ||
      typeof item.productId !== 'string' ||
      !UUID_PATTERN.test(item.productId) ||
      seenProducts.has(item.productId) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity <= 0 ||
      typeof item.unitCost !== 'number' ||
      !Number.isFinite(item.unitCost) ||
      item.unitCost < 0 ||
      Math.round(item.unitCost * 100) !== item.unitCost * 100 ||
      typeof item.unitSellingPrice !== 'number' ||
      !Number.isFinite(item.unitSellingPrice) ||
      item.unitSellingPrice <= 0 ||
      Math.round(item.unitSellingPrice * 100) !==
        item.unitSellingPrice * 100
    ) {
      return res.status(400).json({
        error: 'Check each product, quantity and price'
      });
    }

    seenProducts.add(item.productId);
  }

  let client;
  let transactionStarted = false;

  try {
    client = await req.app.locals.pool.connect();

    await client.query('BEGIN');
    transactionStarted = true;

    // Prevent duplicate submissions.
    await client.query(
      `SELECT pg_advisory_xact_lock(
         hashtext($1),
         hashtext($2)
       )`,
      [req.shopId, requestId]
    );

    const existing = await client.query(
      `SELECT id
       FROM stock_transfers
       WHERE shop_id = $1
         AND request_id = $2`,
      [req.shopId, requestId]
    );

    if (existing.rows.length > 0) {
      await client.query('COMMIT');
      transactionStarted = false;

      return res.status(200).json({
        message: 'Transfer was already recorded',
        transferId: existing.rows[0].id,
        duplicate: true
      });
    }

    // Lock selected products before checking stock.
    const productResult = await client.query(
      `SELECT id, sku, name, quantity
       FROM products
       WHERE shop_id = $1
         AND id = ANY($2::uuid[])
       ORDER BY id
       FOR UPDATE`,
      [req.shopId, items.map(item => item.productId)]
    );

    if (productResult.rows.length !== items.length) {
      const error = new Error(
        'One or more products could not be found'
      );
      error.status = 404;
      throw error;
    }

    const products = new Map(
      productResult.rows.map(product => [
        product.id,
        product
      ])
    );

    // Check all quantities before changing stock.
    for (const item of items) {
      const product = products.get(item.productId);

      if (Number(product.quantity) < item.quantity) {
        const error = new Error(
          `Insufficient stock for ${product.name}. Available: ${product.quantity}`
        );
        error.status = 400;
        throw error;
      }
    }

    const transferId = randomUUID();

    await client.query(
      `INSERT INTO stock_transfers (
         id,
         shop_id,
         request_id,
         destination_shop_name,
         transfer_date,
         transferred_by,
         created_by,
         notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        transferId,
        req.shopId,
        requestId,
        DESTINATION_SHOP,
        transferDate,
        transferredBy.trim(),
        req.user.userId,
        notes.trim() || null
      ]
    );

    const savedItems = [];

    for (const item of items) {
      const product = products.get(item.productId);

      const updated = await client.query(
        `UPDATE products
         SET quantity = quantity - $1
         WHERE id = $2
           AND shop_id = $3
         RETURNING quantity`,
        [
          item.quantity,
          item.productId,
          req.shopId
        ]
      );

      await client.query(
        `INSERT INTO stock_transfer_items (
           id,
           transfer_id,
           shop_id,
           product_id,
           product_name,
           sku,
           quantity,
           unit_cost,
           unit_selling_price
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          randomUUID(),
          transferId,
          req.shopId,
          item.productId,
          product.name,
          product.sku,
          item.quantity,
          item.unitCost,
          item.unitSellingPrice
        ]
      );

      await client.query(
        `INSERT INTO stock_movements (
          shop_id, product_id, user_id, movement_type, quantity, unit_cost, notes
        ) VALUES ($1, $2, $3, 'transfer', $4, $5, $6)`,
        [req.shopId, item.productId, req.user.userId, item.quantity,
          item.unitCost, `Transfer ID: ${transferId}`]
      );
      savedItems.push({
        productName: product.name,
        quantity: item.quantity,
        remainingStock: Number(updated.rows[0].quantity)
      });
    }

    await client.query('COMMIT');
    transactionStarted = false;

    return res.status(201).json({
      message: 'Stock transfer recorded successfully',
      transferId,
      destination: DESTINATION_SHOP,
      items: savedItems
    });

  } catch (error) {
    console.error('Transfer recording error:', error.message);

    if (client && transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          'Transfer rollback failed:',
          rollbackError.message
        );
      }
    }

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : 'Could not record stock transfer'
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

module.exports = {
  router,
  initializeTransferTables
};
