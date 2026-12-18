// Blog security: XSS in stored rows and responses, authorization on every admin route, public leaks, rate limit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

let app;
let admin;
let student;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const UUID = '123e4567-e89b-42d3-a456-426614174000';

const EVIL = [
  '<script>alert(1)</script>',
  '<img src=x onerror="alert(1)">',
  '<a href="javascript:alert(1)">click</a>',
  '<iframe src="https://evil.example"></iframe>',
  '<svg onload="alert(1)"></svg>'
].join('');
const assertClean = (value) => {
  const s = JSON.stringify(value);
  expect(s).not.toMatch(/<script|<iframe|<svg|onerror|onload|javascript:|evil\.example/i);
};

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser());
});
afterAll(async () => {
  await h.teardown();
});

describe('stored XSS', () => {
  it('is neutralised in the stored row, the admin responses and the public responses', async () => {
    const created = await request(app)
      .post('/api/admin/blog/posts')
      .set(bearer(admin))
      .send({ title: `XSS ${EVIL}`, excerpt: EVIL, bodyHtml: `<p>safe</p>${EVIL}`, authorName: EVIL, seoTitle: EVIL, tags: ['a<b>c'] });
    expect(created.status).toBe(201);
    assertClean(created.body);
    const { id, slug } = created.body.post;

    const [row] = await h.sql('select * from blog_posts where id = $1', [id]);
    assertClean(row);
    expect(row.body_html).toContain('<p>safe</p>');

    await request(app).post(`/api/admin/blog/posts/${id}/publish`).set(bearer(admin)).send({}).expect(200);
    assertClean((await request(app).get(`/api/admin/blog/posts/${id}`).set(bearer(admin))).body);
    assertClean((await request(app).get('/api/admin/blog/posts').set(bearer(admin))).body);
    const pub = await request(app).get(`/api/blog/posts/${slug}`);
    expect(pub.status).toBe(200);
    assertClean(pub.body);
    assertClean((await request(app).get('/api/blog/posts')).body);
  });

  it('is neutralised on read even when a row was written around the API', async () => {
    const [row] = await h.sql(
      `insert into blog_posts (slug, title, body_html, author_name, status, published_at)
       values ('hand-edited', 'Hand edited', $1, 'Team', 'published', now() - interval '1 day') returning id`,
      [`<p>ok</p>${EVIL}`]
    );
    const pub = await request(app).get('/api/blog/posts/hand-edited');
    expect(pub.status).toBe(200);
    assertClean(pub.body);
    expect(pub.body.post.bodyHtml).toContain('<p>ok</p>');
    const adm = await request(app).get(`/api/admin/blog/posts/${row.id}`).set(bearer(admin));
    assertClean(adm.body);
  });

  it('an image src outside the media route is dropped', async () => {
    const res = await request(app)
      .post('/api/admin/blog/preview')
      .set(bearer(admin))
      .send({ bodyHtml: `<img src="https://evil.example/x.png"><img src="/blog-media/${UUID}" alt="ok">` });
    expect(res.body.bodyHtml).not.toMatch(/evil/);
    expect(res.body.bodyHtml).toContain(`/blog-media/${UUID}`);
  });
});

describe('authorization on every admin blog route', () => {
  const ROUTES = [
    ['get', '/api/admin/blog/posts'],
    ['get', `/api/admin/blog/posts/${UUID}`],
    ['post', '/api/admin/blog/posts'],
    ['put', `/api/admin/blog/posts/${UUID}`],
    ['delete', `/api/admin/blog/posts/${UUID}`],
    ['post', `/api/admin/blog/posts/${UUID}/publish`],
    ['post', `/api/admin/blog/posts/${UUID}/unpublish`],
    ['post', '/api/admin/blog/preview'],
    ['post', '/api/admin/blog/media']
  ];

  it.each(ROUTES)('%s %s: 401 without a token, 403 for a student', async (method, url) => {
    const before = await h.count('blog_posts');
    const anon = await request(app)[method](url).send({ title: 'x', bodyHtml: '<p>x</p>' });
    expect(anon.status).toBe(401);
    const asStudent = await request(app)[method](url).set(bearer(student)).send({ title: 'x', bodyHtml: '<p>x</p>' });
    expect(asStudent.status).toBe(403);
    expect(await h.count('blog_posts')).toBe(before);
  });
});

describe('public responses', () => {
  it('carry no status, user ids, body_text or storage keys and never show a draft', async () => {
    const mk = async (title, publish) => {
      const c = await request(app).post('/api/admin/blog/posts').set(bearer(admin)).send({ title, bodyHtml: '<p>Secret draft words</p>' });
      if (publish) await request(app).post(`/api/admin/blog/posts/${c.body.post.id}/publish`).set(bearer(admin)).send({});
      return c.body.post;
    };
    const live = await mk('Live Leak Check', true);
    const hidden = await mk('Hidden Leak Check', false);

    const up = await request(app)
      .post('/api/admin/blog/media')
      .set(bearer(admin))
      .attach('image', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]), { filename: 'c.png', contentType: 'image/png' });
    await request(app).put(`/api/admin/blog/posts/${live.id}`).set(bearer(admin)).send({ coverMediaId: up.body.media.id });

    const responses = [
      await request(app).get('/api/blog/posts'),
      await request(app).get(`/api/blog/posts/${live.slug}`),
      await request(app).get('/api/blog/sitemap')
    ];
    for (const res of responses) {
      expect(res.status).toBe(200);
      const s = JSON.stringify(res.body);
      expect(s).not.toMatch(/"status"|created_by|createdBy|updatedBy|updated_by|body_text|bodyText|storage|"id"|"_id"/);
      expect(s).not.toContain(admin._id);
      expect(s).not.toContain(hidden.slug);
      expect(s).not.toContain('Hidden Leak Check');
    }
    expect(responses[1].body.post.coverImageUrl).toBe(up.body.media.url);
    expect(Object.keys(responses[2].body.entries[0]).sort()).toEqual(['publishedAt', 'slug', 'updatedAt']);
    expect((await request(app).get(`/api/blog/posts/${hidden.slug}`)).status).toBe(404);
  });

  it('do not need or accept authentication to read, and writes on the public router do not exist', async () => {
    expect((await request(app).post('/api/blog/posts').send({ title: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/api/blog/posts/some-slug`)).status).toBe(404);
  });
});

describe('blogWriteLimiter', () => {
  it('is exported, keyed per user, and answers 429 after the limit', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      const express = h.backendRequire('express');
      const limiters = h.backendRequire('./middleware/rateLimiters');
      expect(typeof limiters.blogWriteLimiter).toBe('function');
      const local = express();
      local.use((req, res, next) => {
        req.user = { id: req.headers['x-user'] };
        next();
      });
      local.use(limiters.make({ windowMs: 60000, limit: 1, message: 'Too many.', keyGenerator: (req) => `u:${req.user.id}` }));
      local.post('/x', (req, res) => res.json({ ok: true }));
      expect((await request(local).post('/x').set('x-user', 'a')).status).toBe(200);
      expect((await request(local).post('/x').set('x-user', 'a')).status).toBe(429);
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });

  it('is applied to the real write routes', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      // Fresh module graph so the limiter reads the env flag at request time (it does) and starts empty.
      const limiters = h.backendRequire('./middleware/rateLimiters');
      const stack = h.backendRequire('./routes/blogAdminRoutes').stack.filter((l) => l.route && l.route.methods && !l.route.methods.get);
      expect(stack.length).toBe(7);
      for (const layer of stack) {
        expect(layer.route.stack.some((s) => s.handle === limiters.blogWriteLimiter)).toBe(true);
      }
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });
});
