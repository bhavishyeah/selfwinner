'use strict';
// Shared by validateCoupon and createOrder. Rounding is the original one: the discounted price is
// price * (1 - percent / 100) and the charge is Math.round(discounted * 100) paise.
const couponRepo = require('../repositories/couponRepo');
class CouponInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CouponInputError';
    this.status = 400;
  }
}
// couponCode: undefined/null (none) or a string; anything else is a 400.
// Returns { code, percent, discountedAmount, amountInPaise }; percent is 0 and code '' when the
// coupon is missing, unknown, expired, used up or restricted to other items.
const applyCoupon = async ({ couponCode, price, userId, itemType, itemId }, client) => {
  if (couponCode !== undefined && couponCode !== null && typeof couponCode !== 'string') {
    throw new CouponInputError('Coupon code must be a string');
  }
  const code = couponRepo.normalizeCode(couponCode);
  const coupon = code ? await couponRepo.findUsable(code, { userId, itemType, itemId }, client) : null;
  const percent = coupon ? coupon.percent : 0;
  const discountedAmount = percent > 0 ? price * (1 - percent / 100) : price;
  return {
    code,
    percent,
    discountedAmount,
    amountInPaise: Math.round(discountedAmount * 100)
  };
};
module.exports = { applyCoupon, CouponInputError };
