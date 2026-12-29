import { describe, it, expect } from 'vitest';
import { render } from '../../entry-server';

describe('entry-server render of the homepage blog block', () => {
  it('has crawlable post links and a link to /blog when posts are given', () => {
    const html = render('/', { latestPosts: [{ slug: 'exam-tips', title: 'Exam tips', excerpt: 'Plan.', publishedAt: '2025-03-05T10:00:00.000Z' }] });
    expect(html).toContain('data-latest-blog');
    expect(html).toMatch(/<a [^>]*href="\/blog\/exam-tips"/);
    expect(html).toContain('href="/blog"');
    expect(html).toContain('Latest from the blog');
  });
  it('renders no block without posts, and does not leak posts into the next render', () => {
    render('/', { latestPosts: [{ slug: 'exam-tips', title: 'Exam tips' }] });
    expect(render('/')).not.toContain('data-latest-blog');
    expect(render('/', { latestPosts: [] })).not.toContain('data-latest-blog');
  });
});
