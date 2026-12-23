"use strict";

class StaffReassignmentError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "StaffReassignmentError";
    this.status = status;
  }
}

async function reassignStaff({ pool, businessId, actorUserId, assignments }) {
  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const owner = await client.query(
      `SELECT id FROM business_users
       WHERE business_id = $1 AND user_id = $2
         AND role = 'owner' AND status = 'active'
       FOR SHARE`,
      [businessId, actorUserId]
    );
    if (!owner.rows.length) {
      throw new StaffReassignmentError(403, "Only the business owner can move or swap staff.");
    }

    const branchIds = [...new Set(assignments.flatMap(item => [item.fromShopId, item.toShopId]))];
    const branches = await client.query(
      `SELECT id, business_id, archived_at
       FROM shops WHERE id = ANY($1::uuid[]) FOR UPDATE`,
      [branchIds]
    );
    if (branches.rows.length !== branchIds.length ||
        branches.rows.some(branch => branch.business_id !== businessId || branch.archived_at !== null)) {
      throw new StaffReassignmentError(400, "Every source and destination must be an active branch in this business.");
    }

    const userIds = assignments.map(item => item.userId);
    const users = await client.query(
      "SELECT id FROM users WHERE id = ANY($1::uuid[]) FOR UPDATE",
      [userIds]
    );
    if (users.rows.length !== userIds.length) {
      throw new StaffReassignmentError(404, "One or more staff accounts could not be found.");
    }

    const validated = [];
    for (const assignment of assignments) {
      const source = await client.query(
        `SELECT su.role, sa.status AS approval_status, sa.business_id,
                sa.requested_by, sa.reviewed_by, sa.reviewed_at,
                bu.role AS business_role
         FROM shop_users su
         JOIN staff_account_approvals sa
           ON sa.shop_id = su.shop_id AND sa.user_id = su.user_id
         LEFT JOIN business_users bu
           ON bu.business_id = sa.business_id
          AND bu.user_id = su.user_id
          AND bu.status = 'active'
         WHERE su.shop_id = $1 AND su.user_id = $2
         FOR UPDATE OF su, sa`,
        [assignment.fromShopId, assignment.userId]
      );
      if (!source.rows.length || source.rows[0].role !== "staff" ||
          source.rows[0].business_role !== null ||
          source.rows[0].business_id !== businessId) {
        throw new StaffReassignmentError(409, "Each account must be staff assigned to its stated source branch.");
      }

      const destinationMembership = await client.query(
        "SELECT 1 FROM shop_users WHERE shop_id = $1 AND user_id = $2",
        [assignment.toShopId, assignment.userId]
      );
      const destinationApproval = await client.query(
        "SELECT 1 FROM staff_account_approvals WHERE shop_id = $1 AND user_id = $2",
        [assignment.toShopId, assignment.userId]
      );
      if (destinationMembership.rows.length || destinationApproval.rows.length) {
        throw new StaffReassignmentError(409, "This staff member is already assigned to the destination branch.");
      }

      validated.push({
        ...assignment,
        approvalStatus: source.rows[0].approval_status,
        requestedBy: source.rows[0].requested_by,
        reviewedBy: source.rows[0].reviewed_by,
        reviewedAt: source.rows[0].reviewed_at
      });
    }

    for (const assignment of validated) {
      if (assignment.keepSourceAccess) {
        await client.query(
          `INSERT INTO shop_users (shop_id, user_id, role)
           VALUES ($1, $2, 'staff')`,
          [assignment.toShopId, assignment.userId]
        );
        await client.query(
          `INSERT INTO staff_account_approvals
            (shop_id, user_id, business_id, requested_by, status, reviewed_by, reviewed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [assignment.toShopId, assignment.userId, businessId,
            assignment.requestedBy, assignment.approvalStatus,
            assignment.reviewedBy, assignment.reviewedAt]
        );
      } else {
        const membership = await client.query(
          `UPDATE shop_users SET shop_id = $1
           WHERE shop_id = $2 AND user_id = $3 AND role = 'staff'
           RETURNING user_id`,
          [assignment.toShopId, assignment.fromShopId, assignment.userId]
        );
        if (!membership.rows.length) {
          throw new Error("Staff membership changed while reassignment was in progress.");
        }
        const approval = await client.query(
          `UPDATE staff_account_approvals
           SET shop_id = $1, business_id = $4, updated_at = NOW()
           WHERE shop_id = $2 AND user_id = $3
           RETURNING status`,
          [assignment.toShopId, assignment.fromShopId, assignment.userId, businessId]
        );
        if (!approval.rows.length) {
          throw new Error("Staff approval record could not be moved.");
        }
      }

      await client.query(
        `INSERT INTO staff_branch_assignment_history
          (business_id, user_id, from_shop_id, to_shop_id, moved_by,
           previous_approval_status, keep_source_access)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [businessId, assignment.userId, assignment.fromShopId, assignment.toShopId,
          actorUserId, assignment.approvalStatus, assignment.keepSourceAccess]
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;
    return {
      message: assignments.length === 2
        ? "Both staff assignments were swapped successfully."
        : "Staff member moved successfully.",
      assignments: validated.map(item => ({
        userId: item.userId,
        fromShopId: item.fromShopId,
        toShopId: item.toShopId,
        approvalStatus: item.approvalStatus,
        keepSourceAccess: item.keepSourceAccess
      }))
    };
  } catch (error) {
    if (client && transactionStarted) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Staff reassignment rollback failed:", rollbackError.message);
      }
    }
    if (error instanceof StaffReassignmentError) throw error;
    throw new StaffReassignmentError(500, "Staff reassignment failed; no assignments were changed.");
  } finally {
    if (client) client.release();
  }
}

module.exports = { reassignStaff, StaffReassignmentError };
