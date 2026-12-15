const crypto = require('crypto');
const razorpay = require('../config/razorpay');
const purchaseRepo = require('../repositories/purchaseRepo');
const noteRepo = require('../repositories/noteRepo');
const bundleRepo = require('../repositories/bundleRepo');
const couponRepo = require('../repositories/couponRepo');
const { applyCoupon, CouponInputError } = require('../utils/coupon');
const { respondDbError } = require('../utils/dbErrors');
const entitlement = require('../utils/entitlement');

const sendError = (res, error, fallback) => {
  if (error instanceof CouponInputError) {
    return res.status(400).json({ success: false, message: error.message });
  }
  if (respondDbError(res, error)) return;
  return res.status(500).json({ success: false, message: fallback });
};

// Create payment order. The order is also stored as a pending purchase, so verifyPayment can
// take item, user and amount from the server instead of the request.
exports.createOrder = async (req, res) => {
  try {
    const { itemType, itemId, couponCode } = req.body;
    const userId = req.user.id;

    if (!itemType || !itemId) {
      return res.status(400).json({
        success: false,
        message: 'Item type and ID are required'
      });
    }

    let item;
    if (itemType === 'note') {
      item = await noteRepo.findById(itemId);
      if (!item) {
        return res.status(404).json({ success: false, message: 'Note not found' });
      }
    } else if (itemType === 'bundle') {
      item = await bundleRepo.findById(itemId);
      if (!item) {
        return res.status(404).json({ success: false, message: 'Bundle not found' });
      }
    } else {
      return res.status(400).json({
        success: false,
        message: 'Invalid item type. Must be "note" or "bundle"'
      });
    }

    // Inactive items look missing to everyone except admins.
    if (!entitlement.isVisibleTo(req.user, item)) {
      return res.status(404).json({ success: false, message: itemType === 'note' ? 'Note not found' : 'Bundle not found' });
    }

    const itemTitle = item.title;
    const amount = item.price;

    if (!amount || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Item price must be greater than 0'
      });
    }

    if (await entitlement.hasItemAccess(req.user, itemType, item.id)) {
      return res.status(409).json({ success: false, message: 'You already own this item' });
    }

    const coupon = await applyCoupon({ couponCode, price: amount, userId, itemType, itemId: item.id });
    const originalInPaise = Math.round(amount * 100);

    const order = await razorpay.orders.create({
      amount: coupon.amountInPaise,
      currency: 'INR',
      receipt: `rcpt_${Date.now()}`,
      notes: { userId, itemType, itemId: item.id, itemTitle, couponCode: coupon.code, discountPercent: coupon.percent }
    });

    await purchaseRepo.createPending({
      userId,
      itemType,
      itemId: item.id,
      itemTitle,
      orderId: order.id,
      amountInPaise: order.amount,
      originalInPaise,
      couponCode: coupon.code,
      discountPercent: coupon.percent
    });

    res.status(200).json({
      success: true,
      order: {
        id: order.id,
        amount: order.amount,
        currency: order.currency,
        itemType,
        itemId,
        itemTitle,
        couponCode: coupon.code,
        discountPercent: coupon.percent,
        originalAmount: amount,
        finalAmount: coupon.discountedAmount
      }
    });
  } catch (error) {
    console.error('Create order error:', error && error.message);
    if (error instanceof CouponInputError) return sendError(res, error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Failed to create payment order'
    });
  }
};
// Coupon preview. Never creates a Razorpay order.
exports.validateCoupon = async (req, res) => {
  try {
    const { couponCode, itemType, itemId } = req.body || {};
    if (couponCode === undefined || couponCode === null || (typeof couponCode === 'string' && !couponCode.trim())) {
      return res.status(400).json({ success: false, message: 'Coupon code is required' });
    }
    const coupon = await applyCoupon({ couponCode, price: 0, userId: req.user.id, itemType, itemId });

    if (!coupon.percent) {
      return res.status(404).json({ success: false, message: 'Invalid coupon code' });
    }

    return res.status(200).json({
      success: true,
      coupon: {
        code: coupon.code,
        discountPercent: coupon.percent
      }
    });
  } catch (error) {
    return sendError(res, error, 'Failed to validate coupon');
  }
};

// Signature check on equal-length buffers, in constant time.
const signatureMatches = (orderId, paymentId, signature) => {
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const received = Buffer.from(String(signature), 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return received.length === wanted.length && crypto.timingSafeEqual(received, wanted);
};

// Records the coupon use inside the verify transaction. A rule that fails now (expired since the
// order was created, used up meanwhile) does not undo a payment the user already made.
const redeemCoupon = async (tx, { purchaseId, userId, couponCode }) => {
  const result = await couponRepo.redeem({ code: couponCode, userId, purchaseId }, tx);
  if (!result.redeemed) {
    console.warn(`Coupon ${couponCode} not redeemed for purchase ${purchaseId}: ${result.reason}`);
  }
};

// Verify payment
exports.verifyPayment = async (req, res) => {
  try {
    const { orderId, paymentId, signature } = req.body;
    const userId = req.user.id;

    if (!orderId || !paymentId || !signature || [orderId, paymentId, signature].some((v) => typeof v !== 'string')) {
      return res.status(400).json({
        success: false,
        message: 'Missing payment details'
      });
    }

    if (!signatureMatches(orderId, paymentId, signature)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment signature'
      });
    }

    // The order is the server's record. Another user's order is a 404.
    const order = await purchaseRepo.findOrderForUser(userId, orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    // Item and amount in the body are never used. When the client sends them they must agree
    // with the stored order, otherwise nothing is recorded.
    const { itemType, itemId, amount } = req.body;
    const storedItemId = order.note_id || order.bundle_id;
    if (
      (itemType !== undefined && itemType !== order.item_type) ||
      (itemId !== undefined && String(itemId) !== storedItemId) ||
      (amount !== undefined && Number(amount) !== order.amount_paise)
    ) {
      return res.status(400).json({ success: false, message: 'Payment does not match the order' });
    }

    if (order.status === 'pending') {
      // Network call first, so no row lock is held while waiting for Razorpay.
      const payment = await razorpay.payments.fetch(paymentId);
      const paid = payment && payment.order_id === orderId && Number(payment.amount) === order.amount_paise &&
        (payment.status === 'captured' || payment.status === 'authorized');
      if (!paid) {
        return res.status(400).json({ success: false, message: 'Payment does not match the order' });
      }
    }

    const result = await purchaseRepo.completePending({ userId, orderId, paymentId, signature, onRedeem: redeemCoupon });
    if (result.notFound) return res.status(404).json({ success: false, message: 'Order not found' });
    if (result.conflict) return res.status(409).json({ success: false, message: 'Order cannot be paid' });
    if (result.replay) {
      return res.status(200).json({
        success: true,
        message: 'Purchase already recorded',
        purchase: result.purchase
      });
    }

    res.status(200).json({
      success: true,
      message: 'Payment verified successfully',
      purchase: result.purchase
    });
  } catch (error) {
    console.error('Verify payment error:', error && error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Payment verification failed'
    });
  }
};
// Get user purchases
exports.getUserPurchases = async (req, res) => {
  try {
    const userId = req.user.id;
    console.log('📥 Get purchases for user:', userId);

    const purchases = await purchaseRepo.listCompletedWithNotes(userId);

    console.log('✅ Found purchases:', purchases.length);

    res.status(200).json({
      success: true,
      purchases
    });
  } catch (error) {
    console.error('❌ Get purchases error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Failed to get purchases'
    });
  }
};

// Check access to item
exports.checkAccess = async (req, res) => {
  try {
    const { itemType, itemId } = req.params;
    const userId = req.user.id;

    console.log('🔍 Check access:', { userId, itemType, itemId });

    let item;
    if (itemType === 'note') {
      item = await noteRepo.findById(itemId);
    } else if (itemType === 'bundle') {
      item = await bundleRepo.findById(itemId);
    }

    // Inactive items look missing to everyone except admins.
    if (item && !entitlement.isVisibleTo(req.user, item)) {
      return res.status(404).json({ success: false, message: 'Item not found' });
    }

    // Free items, direct purchases and purchased bundles are all decided by one function.
    const hasAccess = await entitlement.hasItemAccess(req.user, itemType, itemId);

    console.log('Purchase found:', hasAccess);

    res.status(200).json({
      success: true,
      hasAccess
    });
  } catch (error) {
    console.error('❌ Check access error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Failed to check access'
    });
  }
};
