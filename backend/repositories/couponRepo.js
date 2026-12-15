'use strict';
// coupons, coupon_items (item restriction) and coupon_redemptions (use tracking).
const { run, isUuid } = require('./_shared');
const normalizeCode = (code) => String(code === undefined || code === null ? '' : code).trim().toUpperCase();
// Returns { code, percent } for a coupon that can be used now, or null. The code is trimmed and
// uppercased first. Optional context narrows the check:
//   userId  -> per-user limit from coupon_redemptions
//   itemType/itemId -> coupon_items restriction (a coupon without rows applies to every item)
const findUsable = async (code, { userId, itemType, itemId } = {}, client) => {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  const { rows } = await run(client)(
    `select c.id, c.code, c.percent, c.per_user_limit from coupons c
      where c.code = $1 and c.active
        and (c.expires_at is null or c.expires_at > now())
        and (c.max_uses is null or c.used_count < c.max_uses)`,
    [normalized]
  );
  const coupon = rows[0];
  if (!coupon) return null;
  if (itemType === 'note' || itemType === 'bundle') {
    const column = itemType === 'note' ? 'note_id' : 'bundle_id';
    const { rows: restriction } = await run(client)(
      `select count(*)::int as total,
              count(*) filter (where ${column} = $2::uuid)::int as matching
         from coupon_items where coupon_id = $1`,
      [coupon.id, isUuid(itemId) ? itemId : '00000000-0000-0000-0000-000000000000']
    );
    if (restriction[0].total > 0 && restriction[0].matching === 0) return null;
  }
  if (coupon.per_user_limit !== null && isUuid(userId)) {
    const { rows: used } = await run(client)(
      'select count(*)::int as n from coupon_redemptions where coupon_id = $1 and user_id = $2',
      [coupon.id, userId]
    );
    if (used[0].n >= coupon.per_user_limit) return null;
  }
  return { code: coupon.code, percent: coupon.percent };
};
const findActiveByCode = (code, client) => findUsable(code, {}, client);
// Locks the coupon row, re-checks every rule and records the redemption. Must run inside the
// verify transaction. A failing rule returns { redeemed: false, reason } and writes nothing.
const redeem = async ({ code, userId, purchaseId }, client) => {
  const normalized = normalizeCode(code);
  if (!normalized) return { redeemed: false, reason: 'no coupon' };
  const { rows } = await client.query(
    `select id, active, expires_at, max_uses, used_count, per_user_limit,
            (expires_at is not null and expires_at <= now()) as expired
       from coupons where code = $1 for update`,
    [normalized]
  );
  const coupon = rows[0];
  if (!coupon) return { redeemed: false, reason: 'unknown coupon' };
  if (!coupon.active) return { redeemed: false, reason: 'inactive' };
  if (coupon.expired) return { redeemed: false, reason: 'expired' };
  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) return { redeemed: false, reason: 'usage limit reached' };
  if (coupon.per_user_limit !== null) {
    const { rows: used } = await client.query(
      'select count(*)::int as n from coupon_redemptions where coupon_id = $1 and user_id = $2',
      [coupon.id, userId]
    );
    if (used[0].n >= coupon.per_user_limit) return { redeemed: false, reason: 'per-user limit reached' };
  }
  await client.query('insert into coupon_redemptions (coupon_id, user_id, purchase_id) values ($1, $2, $3)', [
    coupon.id,
    userId,
    purchaseId
  ]);
  await client.query('update coupons set used_count = used_count + 1 where id = $1', [coupon.id]);
  return { redeemed: true };
};
module.exports = { normalizeCode, findUsable, findActiveByCode, redeem };
