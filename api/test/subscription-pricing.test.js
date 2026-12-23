"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateBranchSubscription } = require("../lib/subscription-pricing");

test("charges KSh 50 for each of the first three active branches", () => {
  for (const [count, expected] of [[0, 0], [1, 50], [2, 100], [3, 150]]) {
    assert.equal(
      calculateBranchSubscription({ activeBranchCount: count }).estimatedMonthlyTotalKes,
      expected
    );
  }
});

test("charges KSh 40 for every active branch after the third", () => {
  for (const [count, expected] of [[4, 190], [5, 230], [6, 270], [10, 430]]) {
    const result = calculateBranchSubscription({ activeBranchCount: count });
    assert.equal(result.estimatedMonthlyTotalKes, expected);
    assert.equal(result.discountedBranchCount, Math.max(0, count - 3));
  }
});

test("keeps the original exempt business free regardless of branch count", () => {
  const result = calculateBranchSubscription({
    activeBranchCount: 12,
    billingExempt: true
  });
  assert.equal(result.estimatedMonthlyTotalKes, 0);
  assert.equal(result.discountedBranchCount, 9);
});

test("supports configured policy values without changing the agreed defaults", () => {
  const result = calculateBranchSubscription({
    activeBranchCount: 5,
    monthlyPriceKes: 60,
    discountAfterCount: 2,
    discountKes: 15
  });
  assert.equal(result.estimatedMonthlyTotalKes, 210);
  assert.equal(result.standardBranchCount, 2);
  assert.equal(result.discountedBranchCount, 3);
});

test("rejects invalid counts and impossible discount settings", () => {
  assert.throws(() => calculateBranchSubscription({ activeBranchCount: -1 }), TypeError);
  assert.throws(() => calculateBranchSubscription({ activeBranchCount: 2.5 }), TypeError);
  assert.throws(() => calculateBranchSubscription({
    activeBranchCount: 4, discountAfterCount: 0
  }), RangeError);
  assert.throws(() => calculateBranchSubscription({
    activeBranchCount: 4, discountKes: 51
  }), RangeError);
});
