/**
 * Test-only seeding helpers over the embedded Postgres database.
 *
 * They write through plain parameterised SQL on the test's own connection, never through the
 * application repositories, so a repository bug cannot hide itself. Tests read state back with
 * the same `sql(text, params)` helper. Every value is a bind parameter.
 */
const { hashPassword } = require('../../utils/password');

const num = (v) => (v === null || v === undefined ? v : Number(v));

const build = (getClient) => {
  const sql = async (text, params = []) => (await getClient().query(text, params)).rows;

  const insertUser = async ({ email, name, password, role = 'student', isActive = true, googleId } = {}) => {
    const hash = password === undefined ? null : await hashPassword(password);
    const [r] = await sql(
      `insert into users (email, name, password_hash, role, is_active, google_id)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [String(email).trim().toLowerCase(), name, hash, role, isActive !== false, googleId || null]
    );
    return {
      _id: r.id,
      id: r.id,
      email: r.email,
      name: r.name,
      password: r.password_hash,
      role: r.role,
      isActive: r.is_active,
      googleId: r.google_id || undefined,
      createdAt: r.created_at
    };
  };

  const insertNote = async (d) => {
    const [r] = await sql(
      `insert into notes (title, description, college, course, semester, subject, price, pdf_path, status, uploaded_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [
        d.title,
        d.description,
        d.college,
        d.course,
        d.semester,
        d.subject,
        d.price === undefined ? 0 : d.price,
        d.pdfPath,
        d.status || 'active',
        d.uploadedBy ? String(d.uploadedBy) : null
      ]
    );
    return {
      _id: r.id,
      id: r.id,
      title: r.title,
      description: r.description,
      college: r.college,
      course: r.course,
      semester: r.semester,
      subject: r.subject,
      price: num(r.price),
      pdfPath: r.pdf_path,
      status: r.status,
      uploadedBy: r.uploaded_by,
      views: r.views,
      purchases: r.purchases,
      createdAt: r.created_at
    };
  };

  const insertBundle = async (d) => {
    const [r] = await sql(
      `insert into bundles (title, description, price, college, course, semester, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [d.title, d.description, d.price, d.college, d.course, d.semester, d.status || 'active', d.createdBy ? String(d.createdBy) : null]
    );
    const ids = [...new Set((d.noteIds || []).map(String))];
    for (let i = 0; i < ids.length; i += 1) {
      await sql('insert into bundle_notes (bundle_id, note_id, position) values ($1, $2, $3)', [r.id, ids[i], i]);
    }
    return {
      _id: r.id,
      id: r.id,
      title: r.title,
      description: r.description,
      price: num(r.price),
      noteIds: ids,
      college: r.college,
      course: r.course,
      semester: r.semester,
      status: r.status,
      createdBy: r.created_by,
      purchases: r.purchases,
      createdAt: r.created_at
    };
  };

  const insertPurchase = async (d) => {
    const status = d.status || 'completed';
    const [r] = await sql(
      `insert into purchases (user_id, item_type, note_id, bundle_id, amount, status, order_id, payment_id, signature,
                              platform_fee, creator_share)
       select $1::uuid, $2::text, $3::uuid, $4::uuid, a.amt, $6::text, $7::text, $8::text, $9::text,
              round(a.amt * 0.05, 2), a.amt - round(a.amt * 0.05, 2)
         from (select round($5::numeric, 2) as amt) a
       returning *`,
      [
        String(d.userId),
        d.itemType,
        d.itemType === 'note' ? String(d.itemId) : null,
        d.itemType === 'bundle' ? String(d.itemId) : null,
        d.amount,
        status,
        d.orderId,
        d.paymentId || null,
        d.signature || null
      ]
    );
    return {
      _id: r.id,
      id: r.id,
      userId: r.user_id,
      itemType: r.item_type,
      itemId: r.note_id || r.bundle_id,
      amount: num(r.amount),
      paymentId: r.payment_id,
      orderId: r.order_id,
      status: r.status,
      createdAt: r.created_at
    };
  };

  // Distinct, ordered creation times for deterministic "newest first" oracles.
  const setCreatedAt = async (table, doc, date) => {
    if (!['notes', 'bundles', 'purchases'].includes(table)) throw new Error(`setCreatedAt: unsupported table ${table}`);
    await sql(`update ${table} set created_at = $1 where id = $2`, [date, String(doc._id)]);
  };

  return { sql, insertUser, insertNote, insertBundle, insertPurchase, setCreatedAt };
};

module.exports = { build };
