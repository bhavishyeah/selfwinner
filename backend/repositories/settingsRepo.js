'use strict';
const { run, inTransaction, invalidInput } = require('./_shared');

// The only keys the admin settings screen reads and writes (pages/Admin.tsx). Anything else is rejected.
const SETTING_KEYS = [
  'platformName',
  'allowRegistrations',
  'allowUploads',
  'allowPurchases',
  'maintenanceMode',
  'announcementBanner',
  'bannerEnabled',
  'announcementType',
  'announcementExpiry'
];
// The subset any visitor may read (GET /api/settings/public). Never add a private key here.
const PUBLIC_SETTING_KEYS = ['announcementBanner', 'bannerEnabled', 'announcementType', 'announcementExpiry'];

const MAX_TEXT = 500;
// A setting value is a boolean or a short string.
const validValue = (value) => typeof value === 'boolean' || (typeof value === 'string' && value.length <= MAX_TEXT);

// Throws an error the errorMiddleware maps to 400 when a key is unknown or a value has the wrong type.
const assertValidUpdates = (updates) => {
  if (updates === null || typeof updates !== 'object' || Array.isArray(updates)) throw invalidInput('settings must be an object');
  for (const [key, value] of Object.entries(updates)) {
    if (!SETTING_KEYS.includes(key)) throw invalidInput(`unknown setting: ${key}`);
    if (!validValue(value)) throw invalidInput(`invalid value for setting: ${key}`);
  }
};

// { key: value } for every setting.
const getAll = async (client) => {
  const { rows } = await run(client)('select key, value from settings order by key');
  return rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
};
// { key: value } for the public keys only.
const getPublic = async (client) => {
  const { rows } = await run(client)('select key, value from settings where key = any($1::text[]) order by key', [
    PUBLIC_SETTING_KEYS
  ]);
  return rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
};
const upsertMany = (updates, client) =>
  inTransaction(client, async (tx) => {
    assertValidUpdates(updates);
    for (const [key, value] of Object.entries(updates)) {
      await tx.query(
        `insert into settings (key, value) values ($1, $2::jsonb)
         on conflict (key) do update set value = excluded.value`,
        [key, JSON.stringify(value)]
      );
    }
    return getAll(tx);
  });
module.exports = { SETTING_KEYS, PUBLIC_SETTING_KEYS, assertValidUpdates, getAll, getPublic, upsertMany };
