"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeStaffReassignments } = require("../lib/staff-reassignment");

const userA = "11111111-1111-4111-8111-111111111111";
const userB = "22222222-2222-4222-8222-222222222222";
const branchA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const branchB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("accepts one owner-requested staff move", () => {
  assert.deepEqual(
    normalizeStaffReassignments([{ userId: userA, fromShopId: branchA, toShopId: branchB }]),
    [{ userId: userA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: false }]
  );
});

test("accepts a two-person branch swap", () => {
  assert.deepEqual(
    normalizeStaffReassignments([
      { userId: userA, fromShopId: branchA, toShopId: branchB },
      { userId: userB, fromShopId: branchB, toShopId: branchA }
    ]).length,
    2
  );
});

test("rejects more than two assignments and empty requests", () => {
  assert.throws(() => normalizeStaffReassignments([]), TypeError);
  assert.throws(() => normalizeStaffReassignments([{}, {}, {}]), TypeError);
});

test("rejects invalid IDs and same-branch moves", () => {
  assert.throws(() => normalizeStaffReassignments([
    { userId: "not-a-uuid", fromShopId: branchA, toShopId: branchB }
  ]), TypeError);
  assert.throws(() => normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchA }
  ]), TypeError);
});

test("rejects duplicate users, sources and destinations", () => {
  assert.throws(() => normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchB },
    { userId: userA, fromShopId: branchB, toShopId: branchA }
  ]), TypeError);
  assert.throws(() => normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchB },
    { userId: userB, fromShopId: branchA, toShopId: branchB }
  ]), TypeError);
});

test("defaults to revoking source access unless explicitly retained", () => {
  assert.equal(normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchB }
  ])[0].keepSourceAccess, false);
  assert.equal(normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: true }
  ])[0].keepSourceAccess, true);
});

test("rejects non-boolean source-access retention flags", () => {
  assert.throws(() => normalizeStaffReassignments([
    { userId: userA, fromShopId: branchA, toShopId: branchB, keepSourceAccess: "yes" }
  ]), TypeError);
});
