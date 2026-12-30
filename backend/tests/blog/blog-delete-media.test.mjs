// Deleting a blog post removes the images only that post used (rows and storage objects).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
import { buildPng } from './image-fixtures.mjs';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
const auth = () => ({ Authorization: `Bearer ${h.tokenFor(admin)}` });
const objects = () => h.getFakeStorage().objects;
let n = 0;
const uploadImage = async () => {
  n += 1;
  const res = await request(app)
    .post('/api/admin/blog/media')
    .set(auth())
    .attach('image', buildPng(), { filename: `i${n}.png`, contentType: 'image/png' });
  expect(res.status).toBe(201);
  const id = res.body.media.id;
  const rows = await h.sql('select storage_key from blog_media where id = $1', [id]);
  return { id, key: `blog-images:${rows[0].storage_key}` };
};
const img = (m) => `<img src="/blog-media/${m.id}" alt="x">`;
const createPost = async (body) => {
  const res = await request(app).post('/api/admin/blog/posts').set(auth()).send({ title: `Post ${h.uniq()}`, bodyHtml: '<p>Text</p>', ...body });
  expect(res.status).toBe(201);
  return res.body.post;
};
const remove = (id) => request(app).delete(`/api/admin/blog/posts/${id}`).set(auth());
const rowExists = async (m) => (await h.count('blog_media', `id = '${m.id}'`)) === 1;

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});

describe('DELETE /api/admin/blog/posts/:id and its images', () => {
  it('removes the cover and the body images that only this post used', async () => {
    const [cover, a, b] = [await uploadImage(), await uploadImage(), await uploadImage()];
    const post = await createPost({ coverMediaId: cover.id, bodyHtml: `<p>x</p>${img(a)}${img(b)}` });
    expect((await remove(post.id)).status).toBe(200);
    for (const m of [cover, a, b]) {
      expect(await rowExists(m)).toBe(false);
      expect(objects().has(m.key)).toBe(false);
    }
  });
  it('keeps an image another post still uses, as cover or in its body', async () => {
    const [shared, sharedCover] = [await uploadImage(), await uploadImage()];
    const keeper = await createPost({ coverMediaId: sharedCover.id, bodyHtml: `<p>y</p>${img(shared)}` });
    const doomed = await createPost({ coverMediaId: sharedCover.id, bodyHtml: `<p>z</p>${img(shared)}` });
    expect((await remove(doomed.id)).status).toBe(200);
    for (const m of [shared, sharedCover]) {
      expect(await rowExists(m)).toBe(true);
      expect(objects().has(m.key)).toBe(true);
    }
    expect((await remove(keeper.id)).status).toBe(200);
    for (const m of [shared, sharedCover]) expect(await rowExists(m)).toBe(false);
  });
  it('keeps an uploaded image that no post uses', async () => {
    const unused = await uploadImage();
    const post = await createPost({});
    expect((await remove(post.id)).status).toBe(200);
    expect(await rowExists(unused)).toBe(true);
    expect(objects().has(unused.key)).toBe(true);
  });
  it('still deletes the post and its rows when the storage delete fails', async () => {
    const m = await uploadImage();
    const post = await createPost({ bodyHtml: `<p>q</p>${img(m)}` });
    const driver = h.getFakeStorage();
    const original = driver.remove;
    driver.remove = async () => {
      throw new Error('storage down');
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await remove(post.id)).status).toBe(200);
    } finally {
      driver.remove = original;
      log.mockRestore();
    }
    expect(await h.count('blog_posts', `id = '${post.id}'`)).toBe(0);
    expect(await rowExists(m)).toBe(false);
    expect(objects().has(m.key)).toBe(true);
  });
});
