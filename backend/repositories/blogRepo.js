'use strict';
// Blog posts and uploaded images. Parameterized SQL only. A post is public when
// status = 'published' and published_at <= now(): a future published_at is a scheduled post.
const { isUuid, run, escapeLike, str, buildSet } = require('./_shared');
const { sanitizeBody } = require('../utils/blogSanitizer');

const PUBLIC_WHERE = "status = 'published' and published_at <= now()";
const LIST_COLUMNS =
  'id, slug, title, excerpt, cover_media_id, tags, seo_title, seo_description, author_name, status, published_at, reading_minutes, created_by, updated_by, created_at, updated_at';
const POST_COLUMNS = `${LIST_COLUMNS}, body_html`;

const mediaUrl = (id) => (id ? `/blog-media/${id}` : null);

// Public shape: a fixed field list. No ids of users, status, body_text or storage keys.
const toPublicPost = (row, { withBody = false } = {}) => {
  if (!row) return null;
  const post = {
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverImageUrl: mediaUrl(row.cover_media_id),
    tags: row.tags,
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    authorName: row.author_name,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    readingMinutes: row.reading_minutes
  };
  // Cleaned again on read, so an old or hand-edited row cannot put script into a page.
  if (withBody) post.bodyHtml = sanitizeBody(row.body_html).html;
  return post;
};

const stateOf = (row) => {
  if (row.status !== 'published') return 'draft';
  return new Date(row.published_at).getTime() > Date.now() ? 'scheduled' : 'published';
};

const toAdminPost = (row, { withBody = true } = {}) => {
  if (!row) return null;
  const post = {
    id: row.id,
    _id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverMediaId: row.cover_media_id,
    coverImageUrl: mediaUrl(row.cover_media_id),
    tags: row.tags,
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    authorName: row.author_name,
    status: row.status,
    state: stateOf(row),
    publishedAt: row.published_at,
    readingMinutes: row.reading_minutes,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (withBody) post.bodyHtml = sanitizeBody(row.body_html).html;
  return post;
};

const clampPage = (page, limit, maxLimit, defaultLimit) => {
  const l = Math.min(Math.max(parseInt(limit, 10) || defaultLimit, 1), maxLimit);
  const p = Math.max(parseInt(page, 10) || 1, 1);
  return { page: p, limit: l, offset: (p - 1) * l };
};

/* ---------- public ---------- */
const listPublic = async ({ page, limit, tag } = {}, client) => {
  const paging = clampPage(page, limit, 20, 10);
  const params = [];
  let where = PUBLIC_WHERE;
  if (str(tag)) {
    params.push(String(tag));
    where += ` and $${params.length}::text = any(tags)`;
  }
  const total = (await run(client)(`select count(*)::int as n from blog_posts where ${where}`, params)).rows[0].n;
  const { rows } = await run(client)(
    `select ${LIST_COLUMNS} from blog_posts where ${where}
      order by published_at desc, id desc limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, paging.limit, paging.offset]
  );
  return {
    posts: rows.map((r) => toPublicPost(r)),
    page: paging.page,
    limit: paging.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / paging.limit))
  };
};

const getPublicBySlug = async (slug, client) => {
  const { rows } = await run(client)(`select ${POST_COLUMNS} from blog_posts where slug = $1 and ${PUBLIC_WHERE}`, [
    String(slug)
  ]);
  return toPublicPost(rows[0], { withBody: true });
};

// Redirects point at a post id, so every old slug of a post finds its current slug after any number of renames.
const recordRedirect = async (oldSlug, postId, client) => {
  await run(client)(
    `insert into blog_slug_redirects (old_slug, post_id) values ($1, $2)
     on conflict (old_slug) do update set post_id = excluded.post_id`,
    [String(oldSlug), postId]
  );
};

const clearRedirect = async (slug, client) => {
  await run(client)('delete from blog_slug_redirects where old_slug = $1', [String(slug)]);
};

// The current slug of the public post an old slug belonged to, or null.
const findRedirectTarget = async (slug, client) => {
  const { rows } = await run(client)(
    `select p.slug from blog_slug_redirects r join blog_posts p on p.id = r.post_id
      where r.old_slug = $1 and p.status = 'published' and p.published_at <= now()`,
    [String(slug)]
  );
  return rows[0] ? rows[0].slug : null;
};

const relatedPublic = async (slug, tags, limit = 3, client) => {
  const { rows } = await run(client)(
    `select ${LIST_COLUMNS} from blog_posts
      where ${PUBLIC_WHERE} and slug <> $1
      order by cardinality(array(select unnest(tags) intersect select unnest($2::text[]))) desc,
               published_at desc, id desc
      limit $3`,
    [String(slug), tags || [], limit]
  );
  return rows.map((r) => toPublicPost(r));
};

const sitemapEntries = async (client) => {
  const { rows } = await run(client)(
    `select slug, updated_at, published_at from blog_posts where ${PUBLIC_WHERE} order by published_at desc, id desc`
  );
  return rows.map((r) => ({ slug: r.slug, updatedAt: r.updated_at, publishedAt: r.published_at }));
};

/* ---------- admin ---------- */
const listAdmin = async ({ search, status, page, limit } = {}, client) => {
  const paging = clampPage(page, limit, 50, 20);
  const where = [];
  const params = [];
  if (str(search)) {
    params.push(`%${escapeLike(search)}%`);
    where.push(`(title ilike $${params.length} or slug ilike $${params.length})`);
  }
  if (status === 'draft') where.push("status = 'draft'");
  else if (status === 'published') where.push("status = 'published' and published_at <= now()");
  else if (status === 'scheduled') where.push("status = 'published' and published_at > now()");
  const clause = where.length ? `where ${where.join(' and ')}` : '';
  const total = (await run(client)(`select count(*)::int as n from blog_posts ${clause}`, params)).rows[0].n;
  const { rows } = await run(client)(
    `select ${LIST_COLUMNS} from blog_posts ${clause}
      order by updated_at desc, id desc limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, paging.limit, paging.offset]
  );
  return {
    posts: rows.map((r) => toAdminPost(r, { withBody: false })),
    page: paging.page,
    limit: paging.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / paging.limit))
  };
};

const getAdmin = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${POST_COLUMNS} from blog_posts where id = $1`, [id]);
  return toAdminPost(rows[0]);
};

const slugExists = async (slug, excludeId, client) => {
  const { rows } = await run(client)('select 1 from blog_posts where slug = $1 and ($2::uuid is null or id <> $2::uuid)', [
    slug,
    excludeId && isUuid(excludeId) ? excludeId : null
  ]);
  return rows.length > 0;
};

const create = async (f, client) => {
  // A new post that takes someone's old slug wins: the old redirect goes away.
  await clearRedirect(f.slug, client);
  const { rows } = await run(client)(
    `insert into blog_posts
       (slug, title, excerpt, body_html, body_text, reading_minutes, cover_media_id, tags, seo_title, seo_description,
        author_name, status, published_at, created_by, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
     returning ${POST_COLUMNS}`,
    [
      f.slug, f.title, f.excerpt, f.bodyHtml, f.bodyText, f.readingMinutes, f.coverMediaId || null, f.tags,
      f.seoTitle || null, f.seoDescription || null, f.authorName, f.status || 'draft', f.publishedAt || null,
      isUuid(f.userId) ? f.userId : null
    ]
  );
  return toAdminPost(rows[0]);
};

const UPDATE_COLUMNS = {
  slug: 'slug',
  title: 'title',
  excerpt: 'excerpt',
  bodyHtml: 'body_html',
  bodyText: 'body_text',
  readingMinutes: 'reading_minutes',
  coverMediaId: 'cover_media_id',
  tags: 'tags',
  seoTitle: 'seo_title',
  seoDescription: 'seo_description',
  authorName: 'author_name'
};

// Only the fields present in `f` change. Status and date go through publish/unpublish.
const update = async (id, f, client) => {
  const { sets, values } = buildSet(f, UPDATE_COLUMNS, 3);
  sets.push(`updated_by = $2`);
  const { rows } = await run(client)(
    `update blog_posts set ${sets.join(', ')} where id = $1 returning ${POST_COLUMNS}`,
    [id, isUuid(f.userId) ? f.userId : null, ...values]
  );
  return toAdminPost(rows[0]);
};

// publishAt (a Date) sets the go-live time. Without it a draft goes live now and a published post keeps its date.
const publish = async (id, publishAt, userId, client) => {
  const { rows } = await run(client)(
    `update blog_posts
        set published_at = coalesce($2::timestamptz, case when status = 'published' then published_at else now() end),
            status = 'published',
            updated_by = $3
      where id = $1
      returning ${POST_COLUMNS}`,
    [id, publishAt || null, isUuid(userId) ? userId : null]
  );
  return toAdminPost(rows[0]);
};

const unpublish = async (id, userId, client) => {
  const { rows } = await run(client)(
    `update blog_posts set status = 'draft', updated_by = $2 where id = $1 returning ${POST_COLUMNS}`,
    [id, isUuid(userId) ? userId : null]
  );
  return toAdminPost(rows[0]);
};

const remove = async (id, client) => {
  const { rows } = await run(client)('delete from blog_posts where id = $1 returning id', [id]);
  return rows.length > 0;
};

/* ---------- media ---------- */
const createMedia = async ({ storageKey, contentType, byteSize, uploadedBy }, client) => {
  const { rows } = await run(client)(
    `insert into blog_media (storage_key, content_type, byte_size, uploaded_by)
     values ($1, $2, $3, $4) returning id, content_type, byte_size, created_at`,
    [storageKey, contentType, byteSize, isUuid(uploadedBy) ? uploadedBy : null]
  );
  return {
    id: rows[0].id,
    url: mediaUrl(rows[0].id),
    contentType: rows[0].content_type,
    byteSize: rows[0].byte_size,
    createdAt: rows[0].created_at
  };
};

// Internal use only: the result carries the storage key and must never be sent to a client.
const getMedia = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)('select id, storage_key, content_type, byte_size from blog_media where id = $1', [id]);
  return rows[0] ? { id: rows[0].id, storageKey: rows[0].storage_key, contentType: rows[0].content_type, byteSize: rows[0].byte_size } : null;
};

const mediaExists = async (id, client) => {
  if (!isUuid(id)) return false;
  const { rows } = await run(client)('select 1 from blog_media where id = $1', [id]);
  return rows.length > 0;
};

// Ids of the images a post uses: its cover and every /blog-media/<uuid> in its body.
const BODY_MEDIA_RE = /\/blog-media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const mediaIdsOfPost = (post) => {
  const ids = new Set();
  if (post && isUuid(post.coverMediaId)) ids.add(post.coverMediaId.toLowerCase());
  const body = (post && post.bodyHtml) || '';
  for (const m of body.matchAll(BODY_MEDIA_RE)) ids.add(m[1].toLowerCase());
  return [...ids];
};
// Deletes the listed images that no other post uses and returns their storage keys.
const deleteUnreferencedMedia = async (ids, postId, client) => {
  const keys = [];
  for (const id of ids) {
    const { rows } = await run(client)(
      `delete from blog_media m
        where m.id = $1
          and not exists (
            select 1 from blog_posts p
             where p.id <> $2 and (p.cover_media_id = m.id or p.body_html ilike '%/blog-media/' || m.id::text || '%')
          )
        returning storage_key`,
      [id, postId]
    );
    if (rows[0]) keys.push(rows[0].storage_key);
  }
  return keys;
};
module.exports = {
  mediaIdsOfPost,
  deleteUnreferencedMedia,
  toPublicPost,
  toAdminPost,
  listPublic,
  getPublicBySlug,
  recordRedirect,
  clearRedirect,
  findRedirectTarget,
  relatedPublic,
  sitemapEntries,
  listAdmin,
  getAdmin,
  slugExists,
  create,
  update,
  publish,
  unpublish,
  remove,
  createMedia,
  getMedia,
  mediaExists
};
