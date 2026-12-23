"use strict";

function calculateBranchSubscription({
  activeBranchCount,
  billingExempt = false,
  monthlyPriceKes = 50,
  discountAfterCount = 3,
  discountKes = 10
}) {
  for (const [name, value] of Object.entries({
    activeBranchCount, monthlyPriceKes, discountAfterCount, discountKes
  })) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(name + " must be a non-negative safe integer.");
    }
  }
  if (discountAfterCount < 1) {
    throw new RangeError("discountAfterCount must be at least 1.");
  }
  if (discountKes > monthlyPriceKes) {
    throw new RangeError("discountKes cannot exceed monthlyPriceKes.");
  }

  const discountedBranchCount = Math.max(0, activeBranchCount - discountAfterCount);
  const standardBranchCount = activeBranchCount - discountedBranchCount;
  const discountedBranchPriceKes = monthlyPriceKes - discountKes;

  return {
    activeBranchCount,
    standardBranchCount,
    discountedBranchCount,
    standardBranchPriceKes: monthlyPriceKes,
    discountedBranchPriceKes,
    estimatedMonthlyTotalKes: billingExempt
      ? 0
      : standardBranchCount * monthlyPriceKes +
        discountedBranchCount * discountedBranchPriceKes
  };
}

module.exports = { calculateBranchSubscription };
