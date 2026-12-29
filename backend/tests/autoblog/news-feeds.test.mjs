// News feed grounding: parsing, freshness, allowlist, redirects, cache. No database, no network (fetch is mocked).
import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const feeds = require('../../services/newsFeeds');
const NOW = new Date('2030-01-01T05:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toUTCString();
const rss = (items) =>
  `<?xml version="1.0"?><rss version="2.0"><channel>${items
    .map(
      (i) =>
        `<item><title>${i.title}</title><link>${i.link}</link><description>${i.desc || ''}</description>${i.date ? `<pubDate>${i.date}</pubDate>` : ''}</item>`
    )
    .join('')}</channel></rss>`;
const response = (body, { status = 200, headers = {} } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] || null },
  text: async () => body
});
beforeEach(() => feeds.clearCache());
describe('parseFeed', () => {
  it('reads RSS items with CDATA and entities', () => {
    const xml = rss([
      {
        title: '<![CDATA[Chip makers &amp; AI: a <b>big</b> shift]]>',
        link: 'https://techcrunch.com/2030/01/01/chips/',
        desc: '&lt;p&gt;Summary with &amp;amp; entity&lt;/p&gt;',
        date: hoursAgo(2)
      }
    ]);
    const [item] = feeds.parseFeed(xml);
    expect(item.title).toBe('Chip makers & AI: a big shift');
    expect(item.summary).toBe('Summary with & entity');
    expect(item.outlet).toBe('TechCrunch');
    expect(item.url).toBe('https://techcrunch.com/2030/01/01/chips/');
    expect(item.publishedAt).toBe(new Date(hoursAgo(2)).toISOString());
  });
  it('reads Atom entries', () => {
    const xml =
      '<feed><entry><title>Atom story</title><link rel="alternate" href="https://www.theverge.com/a?x=1&amp;y=2"/><summary>Short</summary><updated>2030-01-01T03:00:00Z</updated></entry></feed>';
    const [item] = feeds.parseFeed(xml);
    expect(item).toMatchObject({ title: 'Atom story', url: 'https://www.theverge.com/a?x=1&y=2', outlet: 'The Verge' });
  });
});
describe('item rules', () => {
  it('accepts only https allowlisted hosts without credentials', () => {
    expect(feeds.isAllowedUrl('https://www.bbc.co.uk/news/x')).toBe(true);
    expect(feeds.isAllowedUrl('http://www.bbc.co.uk/news/x')).toBe(false);
    expect(feeds.isAllowedUrl('https://evil.example.com/x')).toBe(false);
    expect(feeds.isAllowedUrl('https://techcrunch.com.evil.io/x')).toBe(false);
    expect(feeds.isAllowedUrl('https://user:pw@techcrunch.com/x')).toBe(false);
    expect(feeds.isAllowedUrl(`https://techcrunch.com/${'a'.repeat(500)}`)).toBe(false);
  });
  it('normalises item keys', () => {
    const a = feeds.normalizeItemKey('https://WWW.TechCrunch.com/2030/a/?utm_source=x&fbclid=1#top');
    expect(a).toBe('www.techcrunch.com/2030/a');
    expect(feeds.normalizeItemKey('https://www.techcrunch.com/2030/a')).toBe(a);
  });
  it('finds related items that share title words', () => {
    const mk = (title, key) => ({ title, itemKey: key });
    const main = mk('OpenAI launches new reasoning model for developers', 'a');
    const out = feeds.relatedItems(main, [
      main,
      mk('Developers react to OpenAI reasoning model', 'b'),
      mk('Gardening tips for spring', 'c')
    ]);
    expect(out.map((i) => i.itemKey)).toEqual(['b']);
  });
});
describe('fetchItems', () => {
  const good = (n, hours, host = 'techcrunch.com') => ({
    title: `Story ${n}`,
    link: `https://${host}/2030/story-${n}`,
    desc: `Summary ${n}`,
    date: hoursAgo(hours)
  });
  it('drops stale, undated, future and non-allowlisted items and sorts newest first', async () => {
    const xml = rss([
      good(1, 30),
      good(2, 1),
      good(3, 60),
      { title: 'No date', link: 'https://techcrunch.com/nodate', desc: '' },
      good(4, -5),
      { title: 'Foreign', link: 'https://evil.example.com/x', desc: '', date: hoursAgo(1) }
    ]);
    const out = await feeds.fetchItems('ai', { now: NOW, fetchImpl: async () => response(xml) });
    expect(out.items.map((i) => i.title)).toEqual(['Story 2', 'Story 1']);
    expect(out.okFeeds).toBe(3);
    expect(out.totalFeeds).toBe(3);
  });
  it('tolerates one dead feed', async () => {
    let n = 0;
    const out = await feeds.fetchItems('ai', {
      now: NOW,
      fetchImpl: async () => {
        n += 1;
        if (n === 1) throw new Error('boom');
        return response(rss([good(n, 1, 'venturebeat.com')]));
      }
    });
    expect(out.okFeeds).toBe(2);
    expect(out.items.length).toBe(2);
  });
  it('returns nothing when every feed fails', async () => {
    const out = await feeds.fetchItems('tech', { now: NOW, fetchImpl: async () => response('', { status: 500 }) });
    expect(out).toEqual({ items: [], okFeeds: 0, totalFeeds: 3 });
  });
  it('uses the cache for a second call', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return response(rss([good(1, 1)]));
    };
    await feeds.fetchItems('ai', { now: NOW, fetchImpl });
    await feeds.fetchItems('ai', { now: NOW, fetchImpl });
    expect(calls).toBe(3);
  });
  it('refuses a non-https feed and a redirect to a foreign host', async () => {
    await expect(feeds.fetchFeedText('http://techcrunch.com/feed/', { fetchImpl: async () => response('x') })).rejects.toThrow();
    const redirect = async () => response('', { status: 302, headers: { location: 'https://evil.example.com/feed' } });
    await expect(feeds.fetchFeedText('https://techcrunch.com/feed/', { fetchImpl: redirect })).rejects.toThrow('refused');
  });
  it('follows a redirect inside the allowlist', async () => {
    let n = 0;
    const fetchImpl = async () => {
      n += 1;
      return n === 1 ? response('', { status: 301, headers: { location: 'https://feeds.bbci.co.uk/x.xml' } }) : response('<rss/>');
    };
    expect(await feeds.fetchFeedText('https://techcrunch.com/feed/', { fetchImpl })).toBe('<rss/>');
  });
});
