// Blog lifecycle over HTTP: empty state, draft, publish, schedule, edit, unpublish, delete, audit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

let app;
let admin;
const auth = () => ({ Authorization: `Bearer ${h.tokenFor(admin)}` });
const api = {
  create: (body) => request(app).post('/api/admin/blog/posts').set(auth()).send(body),
  update: (id, body) => request(app).put(`/api/admin/blog/posts/${id}`).set(auth()).send(body),
  publish: (id, body = {}) => request(app).post(`/api/admin/blog/posts/${id}/publish`).set(auth()).send(body),
  unpublish: (id) => request(app).post(`/api/admin/blog/posts/${id}/unpublish`).set(auth()),
  remove: (id) => request(app).delete(`/api/admin/blog/posts/${id}`).set(auth()),
  adminGet: (id) => request(app).get(`/api/admin/blog/posts/${id}`).set(auth()),
  adminList: (query = {}) => request(app).get('/api/admin/blog/posts').query(query).set(auth()),
  list: (query = {}) => request(app).get('/api/blog/posts').query(query),
  bySlug: (slug) => request(app).get(`/api/blog/posts/${slug}`),
  sitemap: () => request(app).get('/api/blog/sitemap')
};

const draft = async (overrides = {}) => {
  const res = await api.create({ title: `Post ${h.uniq()}`, bodyHtml: '<p>Hello world</p>', ...overrides });
  expect(res.status).toBe(201);
  return res.body.post;
};

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});

describe('empty blog', () => {
  it('ships with no rows and the public API answers an empty list', async () => {
    expect(await h.count('blog_posts')).toBe(0);
    expect(await h.count('blog_media')).toBe(0);
    const res = await api.list();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, posts: [], total: 0, page: 1, totalPages: 1 });
    expect((await api.sitemap()).body).toEqual({ success: true, entries: [] });
    expect((await api.bySlug('nothing-here')).status).toBe(404);
    expect(res.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
  });
});

describe('draft, publish, edit, unpublish, delete', () => {
  it('a draft is not public anywhere; publishing makes it public and in the sitemap', async () => {
    const post = await draft({ title: 'My First Post', tags: ['Study Tips', 'exams'], excerpt: 'Short', seoTitle: 'SEO', seoDescription: 'Desc' });
    expect(post).toMatchObject({ slug: 'my-first-post', status: 'draft', state: 'draft', tags: ['study-tips', 'exams'] });

    expect((await api.bySlug(post.slug)).status).toBe(404);
    expect((await api.list()).body.posts.map((p) => p.slug)).not.toContain(post.slug);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).not.toContain(post.slug);
    expect((await api.list({ tag: 'exams' })).body.total).toBe(0);

    const pub = await api.publish(post.id);
    expect(pub.status).toBe(200);
    expect(pub.body.post).toMatchObject({ status: 'published', state: 'published' });

    const one = await api.bySlug(post.slug);
    expect(one.status).toBe(200);
    expect(one.body.post).toEqual({
      slug: 'my-first-post',
      title: 'My First Post',
      excerpt: 'Short',
      coverImageUrl: null,
      tags: ['study-tips', 'exams'],
      seoTitle: 'SEO',
      seoDescription: 'Desc',
      authorName: expect.any(String),
      publishedAt: expect.any(String),
      updatedAt: expect.any(String),
      readingMinutes: 1,
      bodyHtml: '<p>Hello world</p>'
    });
    expect(Array.isArray(one.body.related)).toBe(true);
    const list = await api.list();
    expect(list.body.posts.map((p) => p.slug)).toContain(post.slug);
    expect(list.body.posts[0]).not.toHaveProperty('bodyHtml');
    expect((await api.list({ tag: 'exams' })).body.total).toBe(1);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).toContain(post.slug);
  });

  it('a future published_at is hidden and becomes public with no action once the time passes', async () => {
    const post = await draft({ title: 'Scheduled Post' });
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    const pub = await api.publish(post.id, { publishAt: future });
    expect(pub.status).toBe(200);
    expect(pub.body.post.state).toBe('scheduled');

    expect((await api.bySlug(post.slug)).status).toBe(404);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).not.toContain(post.slug);
    expect((await api.list()).body.posts.map((p) => p.slug)).not.toContain(post.slug);
    expect((await api.adminList({ status: 'scheduled' })).body.posts.map((p) => p.slug)).toContain(post.slug);
    expect((await api.adminList({ status: 'published' })).body.posts.map((p) => p.slug)).not.toContain(post.slug);

    // the clock moves past the go-live time; nothing else happens
    await h.sql("update blog_posts set published_at = now() - interval '1 minute' where id = $1", [post.id]);
    expect((await api.bySlug(post.slug)).status).toBe(200);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).toContain(post.slug);
    expect((await api.adminGet(post.id)).body.post.state).toBe('published');
  });

  it('an edit changes the public output on the next request, and unpublish hides it at once', async () => {
    const post = await draft({ title: 'Editable', bodyHtml: '<p>before</p>' });
    await api.publish(post.id);
    expect((await api.bySlug(post.slug)).body.post.bodyHtml).toBe('<p>before</p>');

    const edited = await api.update(post.id, { title: 'Edited Title', bodyHtml: '<p>after</p>', tags: ['new'] });
    expect(edited.status).toBe(200);
    const after = await api.bySlug(post.slug);
    expect(after.body.post).toMatchObject({ title: 'Edited Title', bodyHtml: '<p>after</p>', tags: ['new'], slug: post.slug });

    const un = await api.unpublish(post.id);
    expect(un.status).toBe(200);
    expect(un.body.post).toMatchObject({ status: 'draft', state: 'draft' });
    expect((await api.bySlug(post.slug)).status).toBe(404);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).not.toContain(post.slug);
  });

  it('a slug change is applied, an unchanged slug is not a conflict', async () => {
    const post = await draft({ title: 'Slug Move' });
    expect((await api.update(post.id, { slug: post.slug, title: 'Slug Move 2' })).status).toBe(200);
    const moved = await api.update(post.id, { slug: 'moved-slug' });
    expect(moved.body.post.slug).toBe('moved-slug');
  });

  it('delete removes the post', async () => {
    const post = await draft({ title: 'Delete Me' });
    await api.publish(post.id);
    expect((await api.remove(post.id)).status).toBe(200);
    expect((await api.bySlug(post.slug)).status).toBe(404);
    expect((await api.adminGet(post.id)).status).toBe(404);
    expect((await api.remove(post.id)).status).toBe(404);
  });

  it('a duplicate slug gives 409 with a clear message', async () => {
    const first = await draft({ title: 'Same Title' });
    const dup = await api.create({ title: 'Same Title', bodyHtml: '<p>x</p>' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/slug already exists/);
    const other = await draft({ title: 'Other Title' });
    expect((await api.update(other.id, { slug: first.slug })).status).toBe(409);
    expect(await h.count('blog_posts', 'slug = $1', [first.slug])).toBe(1);
  });

  it('paging and the public limit cap', async () => {
    for (let i = 0; i < 3; i += 1) {
      const p = await draft({ title: `Paged ${i} ${h.uniq()}` });
      await api.publish(p.id);
    }
    const res = await api.list({ limit: 2, page: 2 });
    expect(res.body.limit).toBe(2);
    expect(res.body.page).toBe(2);
    expect(res.body.posts.length).toBeGreaterThan(0);
    expect((await api.list({ limit: 500 })).body.limit).toBe(20);
    const pages = (await api.list({ limit: 2 })).body.totalPages;
    expect(pages).toBeGreaterThanOrEqual(2);
  });
});

describe('validation', () => {
  it('rejects bad input with 400 and a readable message, never SQL text', async () => {
    const cases = [
      [{ bodyHtml: '<p>x</p>' }, /title is required/],
      [{ title: 'x'.repeat(201) }, /title must be at most 200/],
      [{ title: 'T', excerpt: 'x'.repeat(321) }, /excerpt/],
      [{ title: 'T', tags: ['a', 'b', 'c', 'd', 'e', 'f'] }, /At most 5 tags/],
      [{ title: 'T', slug: 'Bad Slug!' }, /slug may contain/],
      [{ title: 'T', coverMediaId: '123e4567-e89b-42d3-a456-426614174000' }, /coverMediaId/],
      [{ title: 'T', seoTitle: 'x'.repeat(71) }, /seoTitle/],
      [{ title: 123 }, /title must be text/]
    ];
    for (const [body, re] of cases) {
      const res = await api.create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.message).toMatch(re);
    }
    const p = await draft();
    expect((await api.publish(p.id, { publishAt: 'not a date' })).status).toBe(400);
    expect((await api.update('not-a-uuid', { title: 'x' })).status).toBe(404);
  });

  it('cannot publish a post without a body', async () => {
    const p = await draft({ bodyHtml: '' });
    expect((await api.publish(p.id)).status).toBe(400);
  });

  it('title and excerpt markup is stripped to text', async () => {
    const p = await draft({ title: '<b>Bold</b> <script>x()</script>Title', excerpt: '<i>ex</i>' });
    expect(p.title).toBe('Bold Title');
    expect(p.excerpt).toBe('ex');
  });

  it('preview returns the cleaned html', async () => {
    const res = await request(app)
      .post('/api/admin/blog/preview')
      .set(auth())
      .send({ bodyHtml: '<p>ok</p><script>alert(1)</script>' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, bodyHtml: '<p>ok</p>', readingMinutes: 1 });
  });
});

describe('audit log', () => {
  it('records each write with the admin and the target', async () => {
    const post = await draft({ title: 'Audited' });
    await api.update(post.id, { excerpt: 'changed' });
    await api.publish(post.id);
    await api.unpublish(post.id);
    await api.remove(post.id);
    const rows = await h.sql(
      "select action, admin_id, target_type, details from admin_audit_logs where target_id = $1 order by created_at, id",
      [post.id]
    );
    expect(rows.map((r) => r.action)).toEqual([
      'BLOG_POST_CREATED',
      'BLOG_POST_UPDATED',
      'BLOG_POST_PUBLISHED',
      'BLOG_POST_UNPUBLISHED',
      'BLOG_POST_DELETED'
    ]);
    expect(rows.every((r) => r.target_type === 'blog_post' && r.admin_id === admin._id)).toBe(true);
    expect(rows[1].details.changed).toEqual(['excerpt']);
    expect(JSON.stringify(rows)).not.toMatch(/Hello world/);
  });
});
describe('AI draft reviewer note guard', () => {
  const NOTE = '<blockquote><p><strong>REVIEWER NOTE (delete before publishing):</strong> AI-assisted draft.</p></blockquote>';
  it('blocks publishing while the note is in the body, and allows it once removed', async () => {
    const post = await draft({ title: 'Guarded Draft', bodyHtml: `${NOTE}<p>Real text</p>` });
    const blocked = await api.publish(post.id);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/REVIEWER NOTE/);
    expect((await api.adminGet(post.id)).body.post.status).toBe('draft');
    expect((await api.bySlug(post.slug)).status).toBe(404);
    expect((await api.sitemap()).body.entries.map((e) => e.slug)).not.toContain(post.slug);
    expect((await api.update(post.id, { bodyHtml: '<p>Real text</p>' })).status).toBe(200);
    expect((await api.publish(post.id)).status).toBe(200);
    expect((await api.bySlug(post.slug)).status).toBe(200);
  });
  it('blocks a scheduled publish too', async () => {
    const post = await draft({ title: 'Guarded Scheduled', bodyHtml: `${NOTE}<p>Text</p>` });
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    expect((await api.publish(post.id, { publishAt: future })).status).toBe(400);
    expect((await api.adminGet(post.id)).body.post.state).toBe('draft');
  });
  it('does not affect a post without the note', async () => {
    const post = await draft({ title: 'Plain Draft', bodyHtml: '<p>A normal note about reviewer notes.</p>' });
    expect((await api.publish(post.id)).status).toBe(200);
  });
});
