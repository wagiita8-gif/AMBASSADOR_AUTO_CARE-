"use strict";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeStaffReassignments(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    throw new TypeError("Provide one staff move or a two-person branch swap.");
  }

  const assignments = value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`Assignment ${index + 1} must be an object.`);
    }

    const { userId, fromShopId, toShopId } = item;
    const keepSourceAccess = item.keepSourceAccess === undefined ? false : item.keepSourceAccess;
    if (typeof keepSourceAccess !== "boolean") {
      throw new TypeError("keepSourceAccess must be true or false.");
    }
    if (![userId, fromShopId, toShopId].every(
      value => typeof value === "string" && UUID_PATTERN.test(value)
    )) {
      throw new TypeError("Staff and branch IDs must be valid UUIDs.");
    }
    if (fromShopId === toShopId) {
      throw new TypeError("A staff member must move to a different branch.");
    }

    return { userId, fromShopId, toShopId, keepSourceAccess };
  });

  const unique = (key, message) => {
    const values = assignments.map(item => item[key]);
    if (new Set(values).size !== values.length) throw new TypeError(message);
  };

  unique("userId", "A staff member can appear only once in a move or swap.");
  unique("fromShopId", "Each staff member must come from a different source branch.");
  unique("toShopId", "Each staff member must move to a different destination branch.");

  return assignments;
}

module.exports = { normalizeStaffReassignments };
