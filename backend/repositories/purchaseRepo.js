'use strict';
// purchases table. Mappers never output signature, platform_fee or creator_share.
const { isUuid, toNumber, run, str, invalidInput, inTransaction } = require('./_shared');
const BASE_COLUMNS = `p.id, p.user_id, p.item_type, p.note_id, p.bundle_id, p.amount, p.payment_id, p.order_id,
  p.status, p.created_at, p.updated_at, p.refund_reason, p.refunded_at, p.refund_amount, p.refund_type`;
const JOINED_SELECT = `select ${BASE_COLUMNS}, u.email as user_email,
  coalesce(n.title, b.title, p.item_title) as item_title, coalesce(n.price, b.price) as item_price
  from purchases p
  left join users u on u.id = p.user_id
  left join notes n on n.id = p.note_id
  left join bundles b on b.id = p.bundle_id`;
const itemIdOf = (row) => row.note_id || row.bundle_id || null;
const toPurchase = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    userId: row.user_id,
    itemType: row.item_type,
    itemId: itemIdOf(row),
    amount: toNumber(row.amount),
    paymentId: row.payment_id,
    orderId: row.order_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    refundReason: row.refund_reason || undefined,
    refundedAt: row.refunded_at || undefined,
    refundAmount: row.refund_amount === null ? undefined : toNumber(row.refund_amount),
    refundType: row.refund_type || undefined
  };
// Same, with itemId replaced by the item itself ({ id, _id, title, price }) like populate did.
const toPurchaseWithItem = (row) => {
  if (!row) return row;
  const id = itemIdOf(row);
  return {
    ...toPurchase(row),
    itemId: id && row.item_title !== null ? { id, _id: id, title: row.item_title, price: toNumber(row.item_price) } : null
  };
};
// Admin views also carry the buyer: userId becomes { id, _id, email }.
const toPurchaseForAdmin = (row) =>
  row && {
    ...toPurchaseWithItem(row),
    userId: row.user_id ? { id: row.user_id, _id: row.user_id, email: row.user_email } : null
  };
const findById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`${JOINED_SELECT} where p.id = $1`, [id]);
  return toPurchase(rows[0]) || null;
};
const findByUserAndOrder = async (userId, orderId, client) => {
  if (!isUuid(userId)) return null;
  const { rows } = await run(client)(`${JOINED_SELECT} where p.user_id = $1 and p.order_id = $2`, [userId, String(orderId)]);
  return toPurchase(rows[0]) || null;
};
// Server-side order created by createOrder. The expected amount is in paise (what Razorpay charges);
// it is stored in rupees. Coupon fields are kept so verifyPayment can redeem the coupon.
const createPending = async (
  { userId, itemType, itemId, itemTitle, orderId, amountInPaise, originalInPaise, couponCode, discountPercent },
  client
) => {
  const noteId = itemType === 'note' ? itemId : null;
  const bundleId = itemType === 'bundle' ? itemId : null;
  const discounted = couponCode && discountPercent > 0;
  const { rows } = await run(client)(
    `insert into purchases (user_id, item_type, note_id, bundle_id, item_title, amount, status, order_id,
                            coupon_code, discount_percent, discount_amount)
     values ($1, $2, $3, $4, $5, round($6::numeric / 100, 2), 'pending', $7, $8, $9, $10::numeric / 100)
     returning id`,
    [
      userId,
      itemType,
      noteId,
      bundleId,
      itemTitle || null,
      amountInPaise,
      String(orderId),
      discounted ? couponCode : null,
      discounted ? discountPercent : null,
      discounted ? originalInPaise - amountInPaise : null
    ]
  );
  return findById(rows[0].id, client);
};
// Loads the order of this user by order_id (any status). Another user's order is simply not found.
const findOrderForUser = async (userId, orderId, client) => {
  if (!isUuid(userId)) return null;
  const { rows } = await run(client)(
    `select id, status, item_type, note_id, bundle_id, round(amount * 100)::int as amount_paise
       from purchases where user_id = $1 and order_id = $2`,
    [userId, String(orderId)]
  );
  return rows[0] || null;
};
// Completes a pending order in ONE transaction. Returns { purchase, replay }, or { conflict: true }
// when the order is not payable (failed). Throws on any database error (23505 -> 409), which rolls
// everything back. redeemCoupon(tx, row) runs inside the transaction.
const completePending = ({ userId, orderId, paymentId, signature, onRedeem }, client) =>
  inTransaction(client, async (tx) => {
    const { rows: locked } = await tx.query(
      `select id, status, note_id, bundle_id, coupon_code from purchases
        where order_id = $1 and user_id = $2 for update`,
      [String(orderId), userId]
    );
    const row = locked[0];
    if (!row) return { notFound: true };
    if (row.status === 'completed' || row.status === 'refunded') return { purchase: await findById(row.id, tx), replay: true };
    if (row.status !== 'pending') return { conflict: true };
    // 95/5 split computed in SQL on the stored amount so fee + share = amount exactly.
    await tx.query(
      `update purchases
          set status = 'completed', payment_id = $2, signature = $3,
              platform_fee = round(amount * 0.05, 2), creator_share = amount - round(amount * 0.05, 2)
        where id = $1 and status = 'pending'`,
      [row.id, paymentId, signature || null]
    );
    if (row.note_id) await tx.query('update notes set purchases = purchases + 1 where id = $1', [row.note_id]);
    if (row.bundle_id) await tx.query('update bundles set purchases = purchases + 1 where id = $1', [row.bundle_id]);
    if (row.coupon_code && onRedeem) await onRedeem(tx, { purchaseId: row.id, userId, couponCode: row.coupon_code });
    return { purchase: await findById(row.id, tx), replay: false };
  });const ITEM_COLUMN = { note: 'p.note_id', bundle: 'p.bundle_id' };
const hasAccess = async (userId, itemId, itemType, client) => {
  const column = ITEM_COLUMN[itemType];
  if (!column || !isUuid(userId) || !isUuid(itemId)) return false;
  const { rowCount } = await run(client)(
    `select 1 from purchases p where p.user_id = $1 and ${column} = $2 and p.status = 'completed' limit 1`,
    [userId, itemId]
  );
  return rowCount > 0;
};
// True when a completed bundle purchase of the user contains the note.
const userHasNoteViaBundle = async (userId, noteId, client) => {
  if (!isUuid(userId) || !isUuid(noteId)) return false;
  const { rowCount } = await run(client)(
    `select 1 from purchases p join bundle_notes bn on bn.bundle_id = p.bundle_id
      where p.user_id = $1 and p.status = 'completed' and bn.note_id = $2 limit 1`,
    [userId, noteId]
  );
  return rowCount > 0;
};
// Ids of the items of one type the user owns (completed purchases).
const completedItemIds = async (userId, itemType, client) => {
  const column = ITEM_COLUMN[itemType];
  if (!column || !isUuid(userId)) return new Set();
  const { rows } = await run(client)(
    `select ${column} as item_id from purchases p where p.user_id = $1 and p.status = 'completed' and ${column} is not null`,
    [userId]
  );
  return new Set(rows.map((r) => r.item_id));
};
const listByUser = async (userId, client) => {
  if (!isUuid(userId)) return [];
  const { rows } = await run(client)(`${JOINED_SELECT} where p.user_id = $1 order by p.created_at desc, p.id`, [userId]);
  return rows.map(toPurchaseWithItem);
};
const listCompletedForUser = async (userId, client) => {
  if (!isUuid(userId)) return [];
  const { rows } = await run(client)(
    `${JOINED_SELECT} where p.user_id = $1 and p.status = 'completed' order by p.created_at desc, p.id`,
    [userId]
  );
  return rows.map(toPurchaseWithItem);
};
// Completed purchases of a user with the item joined; a bundle's itemId also carries its notes
// ({ id, _id, title, subject }, active notes only, in bundle order) for the dashboard.
const listCompletedWithNotes = async (userId, client) => {
  const purchases = await listCompletedForUser(userId, client);
  const bundleIds = [...new Set(purchases.filter((p) => p.itemType === 'bundle' && p.itemId).map((p) => p.itemId.id))];
  if (bundleIds.length === 0) return purchases;
  const { rows } = await run(client)(
    `select bn.bundle_id, n.id, n.title, n.subject
       from bundle_notes bn join notes n on n.id = bn.note_id
      where bn.bundle_id = any($1::uuid[]) and n.status in ('active', 'approved')
      order by bn.bundle_id, bn.position, n.id`,
    [bundleIds]
  );
  return purchases.map((p) =>
    p.itemType === 'bundle' && p.itemId
      ? {
          ...p,
          itemId: {
            ...p.itemId,
            notes: rows.filter((r) => r.bundle_id === p.itemId.id).map((r) => ({ id: r.id, _id: r.id, title: r.title, subject: r.subject }))
          }
        }
      : p
  );
};
const listFiltered = async ({ status, itemType, limit }, client) => {
  const where = [];
  const params = [];
  if (str(status)) {
    params.push(status);
    where.push(`p.status = $${params.length}`);
  }
  if (str(itemType)) {
    params.push(itemType);
    where.push(`p.item_type = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await run(client)(
    `${JOINED_SELECT} ${where.length ? `where ${where.join(' and ')}` : ''}
      order by p.created_at desc, p.id limit $${params.length}`,
    params
  );
  return rows.map(toPurchaseForAdmin);
};
// Before a user is deleted: keep the buyer id on their purchases (former_user_id) and fail their
// pending orders, because a pending purchase must keep a user (user_id is set null on delete).
const detachUser = async (userId, client) => {
  if (!isUuid(userId)) return 0;
  const { rowCount } = await run(client)(
    `update purchases
        set former_user_id = user_id,
            status = case when status = 'pending' then 'failed' else status end
      where user_id = $1`,
    [userId]
  );
  return rowCount;
};
const listAdmin = ({ status, itemType, limit = 100 } = {}, client) => listFiltered({ status, itemType, limit }, client);
const listTransactions = ({ status, limit = 500 } = {}, client) => listFiltered({ status, limit }, client);
// Atomic claim: only a completed purchase that has no refund in flight or done can be claimed.
const claimRefund = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(
    `update purchases set refund_status = 'processing'
      where id = $1 and status = 'completed' and refund_status is null
      returning id, payment_id, amount`,
    [id]
  );
  return rows[0] ? { id: rows[0].id, paymentId: rows[0].payment_id, amount: toNumber(rows[0].amount) } : null;
};
// Razorpay refused: make the purchase refundable again.
const releaseRefund = async (id, client) => {
  await run(client)(`update purchases set refund_status = null where id = $1 and refund_status = 'processing'`, [id]);
};
// Razorpay accepted. Only a full refund revokes access (status 'refunded').
const finishRefund = async (id, { reason, amount, type, razorpayRefundId }, client) => {
  await run(client)(
    `update purchases
        set status = case when $4 = 'full' then 'refunded' else status end,
            refund_status = 'processed', refund_reason = $2, refunded_at = now(),
            refund_amount = $3::numeric, refund_type = $4, razorpay_refund_id = $5
      where id = $1`,
    [id, reason, amount, type, razorpayRefundId || null]
  );
  return findById(id, client);
};
const countCompleted = async (client) => {
  const { rows } = await run(client)(`select count(*)::int as count from purchases where status = 'completed'`);
  return rows[0].count;
};
// Gross is what buyers paid, net is the platform's 5% fee; both are summed in SQL over completed purchases.
const sumCompletedRevenue = async (client) => {
  const { rows } = await run(client)(
    `select coalesce(sum(amount), 0) as gross, coalesce(sum(platform_fee), 0) as net,
            coalesce(sum(creator_share), 0) as creator_share
       from purchases where status = 'completed'`
  );
  return { gross: toNumber(rows[0].gross), net: toNumber(rows[0].net), creatorShare: toNumber(rows[0].creator_share) };
};
const recentCompleted = async (limit = 10, client) => {
  const { rows } = await run(client)(
    `${JOINED_SELECT} where p.status = 'completed' order by p.created_at desc, p.id limit $1`,
    [limit]
  );
  return rows.map(toPurchaseForAdmin);
};
module.exports = {
  toPurchase,
  findById,
  findByUserAndOrder,
  createPending,
  findOrderForUser,
  completePending,
  hasAccess,
  userHasNoteViaBundle,
  completedItemIds,
  listByUser,
  listCompletedForUser,
  listCompletedWithNotes,
  detachUser,
  listAdmin,
  listTransactions,
  claimRefund,
  releaseRefund,
  finishRefund,
  countCompleted,
  sumCompletedRevenue,
  recentCompleted
};
