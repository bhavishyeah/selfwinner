// Reserved slugs and 301 redirects for renamed posts (migration 0009).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const { RESERVED_SLUGS } = require('../../utils/blogSanitizer.js');

let app;
let admin;
const auth = () => ({ Authorization: `Bearer ${h.tokenFor(admin)}` });
const api = {
  create: (body) => request(app).post('/api/admin/blog/posts').set(auth()).send(body),
  update: (id, body) => request(app).put(`/api/admin/blog/posts/${id}`).set(auth()).send(body),
  publish: (id) => request(app).post(`/api/admin/blog/posts/${id}/publish`).set(auth()).send({}),
  unpublish: (id) => request(app).post(`/api/admin/blog/posts/${id}/unpublish`).set(auth()),
  remove: (id) => request(app).delete(`/api/admin/blog/posts/${id}`).set(auth()),
  bySlug: (slug) => request(app).get(`/api/blog/posts/${slug}`),
  sitemap: () => request(app).get('/api/blog/sitemap')
};

const draft = async (title, extra = {}) => {
  const res = await api.create({ title, bodyHtml: '<p>Hello world</p>', ...extra });
  expect(res.status).toBe(201);
  return res.body.post;
};
const published = async (title) => {
  const post = await draft(title);
  expect((await api.publish(post.id)).status).toBe(200);
  return post;
};
const redirectRows = (where = 'true', params = []) => h.sql(`select old_slug, post_id from blog_slug_redirects where ${where}`, params);

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});

describe('reserved slugs', () => {
  it('lists the seven reserved words', () => {
    expect(RESERVED_SLUGS).toEqual(['tag', 'tags', 'page', 'rss', 'feed', 'new', 'sitemap']);
  });

  it('an explicit reserved slug is rejected on create and on rename', async () => {
    for (const slug of RESERVED_SLUGS) {
      const res = await api.create({ title: `Explicit ${slug}`, slug, bodyHtml: '<p>x</p>' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('That slug is reserved. Choose another.');
    }
    const post = await draft('Rename Target');
    const res = await api.update(post.id, { slug: 'Tag' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('That slug is reserved. Choose another.');
    expect((await h.sql('select slug from blog_posts where id = $1', [post.id]))[0].slug).toBe('rename-target');
  });

  it('a slug derived from the title gets -post instead of failing', async () => {
    expect((await draft('New')).slug).toBe('new-post');
    expect((await draft('Tag')).slug).toBe('tag-post');
    expect((await draft('Sitemap')).slug).toBe('sitemap-post');
  });

  it('a post that already has a reserved slug can still be edited without renaming', async () => {
    const post = await draft('Legacy Post');
    await h.sql("update blog_posts set slug = 'feed' where id = $1", [post.id]);
    expect((await api.update(post.id, { title: 'Legacy Post 2', slug: 'feed' })).status).toBe(200);
  });
});

describe('redirects for renamed posts', () => {
  it('a published post answers 404 with redirectTo on its old slug and 200 on the new one', async () => {
    const post = await published('Rename Me');
    const res = await api.update(post.id, { slug: 'renamed-post' });
    expect(res.status).toBe(200);

    const old = await api.bySlug('rename-me');
    expect(old.status).toBe(404);
    expect(old.body).toEqual({ success: false, message: 'Post not found', redirectTo: 'renamed-post' });
    expect((await api.bySlug('renamed-post')).status).toBe(200);
    expect((await api.bySlug('never-existed')).body).toEqual({ success: false, message: 'Post not found' });
  });

  it('a second rename sends every old slug to the newest one', async () => {
    const post = await published('First Name');
    await api.update(post.id, { slug: 'second-name' });
    await api.update(post.id, { slug: 'third-name' });
    expect((await api.bySlug('first-name')).body.redirectTo).toBe('third-name');
    expect((await api.bySlug('second-name')).body.redirectTo).toBe('third-name');
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [post.id])).toBe(2);
  });

  it('renaming a post that was never published records nothing', async () => {
    const post = await draft('Only Draft');
    await api.update(post.id, { slug: 'only-draft-2' });
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [post.id])).toBe(0);
    expect((await api.bySlug('only-draft')).body).toEqual({ success: false, message: 'Post not found' });
  });

  it('a renamed post that is unpublished again does not redirect', async () => {
    const post = await published('Hidden Again');
    await api.update(post.id, { slug: 'hidden-again-2' });
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [post.id])).toBe(1);
    await api.unpublish(post.id);
    expect((await api.bySlug('hidden-again')).body).toEqual({ success: false, message: 'Post not found' });
  });

  it('a scheduled post does not redirect before its time', async () => {
    const post = await published('Scheduled Move');
    await api.update(post.id, { slug: 'scheduled-move-2' });
    await h.sql("update blog_posts set published_at = now() + interval '1 day' where id = $1", [post.id]);
    expect((await api.bySlug('scheduled-move')).body).toEqual({ success: false, message: 'Post not found' });
  });

  it('taking an old slug as a new slug clears its redirect and the live post wins', async () => {
    const a = await published('Old Address');
    await api.update(a.id, { slug: 'old-address-moved' });
    expect((await api.bySlug('old-address')).body.redirectTo).toBe('old-address-moved');

    const b = await draft('Takes The Address', { slug: 'old-address' });
    expect(b.slug).toBe('old-address');
    expect(await redirectRows('old_slug = $1', ['old-address'])).toEqual([]);
    await api.publish(b.id);
    const res = await api.bySlug('old-address');
    expect(res.status).toBe(200);
    expect(res.body.post.title).toBe('Takes The Address');
  });

  it('a post renamed back to an old slug of its own drops that redirect', async () => {
    const post = await published('Back And Forth');
    await api.update(post.id, { slug: 'back-and-forth-2' });
    await api.update(post.id, { slug: 'back-and-forth' });
    expect((await api.bySlug('back-and-forth')).status).toBe(200);
    expect(await redirectRows('old_slug = $1', ['back-and-forth'])).toEqual([]);
    expect((await api.bySlug('back-and-forth-2')).body.redirectTo).toBe('back-and-forth');
  });

  it('a failed rename (duplicate slug) records nothing', async () => {
    const a = await published('Dup A');
    await published('Dup B');
    const res = await api.update(a.id, { slug: 'dup-b' });
    expect(res.status).toBe(409);
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [a.id])).toBe(0);
  });

  it('deleting the post deletes its redirects', async () => {
    const post = await published('Delete Cascade');
    await api.update(post.id, { slug: 'delete-cascade-2' });
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [post.id])).toBe(1);
    expect((await api.remove(post.id)).status).toBe(200);
    expect(await h.count('blog_slug_redirects', 'post_id = $1', [post.id])).toBe(0);
    expect((await api.bySlug('delete-cascade')).body).toEqual({ success: false, message: 'Post not found' });
  });

  it('the sitemap lists the new slug only', async () => {
    const post = await published('Sitemap Old');
    await api.update(post.id, { slug: 'sitemap-new' });
    const slugs = (await api.sitemap()).body.entries.map((e) => e.slug);
    expect(slugs).toContain('sitemap-new');
    expect(slugs).not.toContain('sitemap-old');
  });
});

describe('migration 0009', () => {
  it('has a slug format check, a post_id index, RLS on, no policies and no API-role grants', async () => {
    const bad = async (slug) => {
      const post = await draft(`Check ${h.uniq()}`);
      try {
        await h.sql('insert into blog_slug_redirects (old_slug, post_id) values ($1, $2)', [slug, post.id]);
        return null;
      } catch (err) {
        return err.code;
      }
    };
    for (const slug of ['Upper', 'a_b', '-a', 'a--b', '', 'a'.repeat(121)]) expect(await bad(slug)).toBe('23514');

    const rls = await h.sql("select relrowsecurity from pg_class where oid = 'public.blog_slug_redirects'::regclass");
    expect(rls[0].relrowsecurity).toBe(true);
    expect(await h.sql("select 1 from pg_policies where tablename = 'blog_slug_redirects'")).toEqual([]);
    expect(
      await h.sql(
        "select 1 from information_schema.role_table_grants where table_name = 'blog_slug_redirects' and grantee in ('anon','authenticated','service_role')"
      )
    ).toEqual([]);
    const idx = await h.sql("select 1 from pg_indexes where tablename = 'blog_slug_redirects' and indexdef like '%(post_id)%'");
    expect(idx.length).toBe(1);
  });
});
