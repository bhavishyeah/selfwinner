// News guards: figures and quotes must come from the sources; links and testimonials stay rejected. Pure functions.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { checkDraft, assertOnlySourceLinks, unsupportedNames } = require('../../services/autoBlogGuards');
const NOW = new Date('2030-06-01T05:00:00Z');
const SOURCE = 'Acme raises $5 million to build chips. Shares rose 12% on 3,500 orders. The firm plans a 2029 launch in 40 cities.';
const filler = (n) => Array.from({ length: n }, (_, i) => `Careful planning${'x'.repeat(i % 3)} makes this idea easier to follow for every student today.`).join(' ');
const body = (extra = '') => `<h2>What happened</h2><p>${filler(25)} ${extra}</p><h2>Why it matters for students</h2><p>${filler(5)}</p>`;
const raw = (extra = '', over = {}) => ({ title: 'Acme chip funding explained simply', excerpt: 'A short summary.', bodyHtml: body(extra), tags: ['chips'], ...over });
const check = (extra, over, kind = 'news_ai') => checkDraft(raw(extra, over), { kind, sourceText: SOURCE, now: NOW });
const reason = (r) => (r.ok ? 'ok' : r.reason);
describe('news figures', () => {
  it('accepts figures that appear in the sources, small integers and recent years', () => {
    expect(reason(check('It raised $5 million and shares rose 12% on 3,500 orders. Three firms and 7 labs watch it in 2030 and 2029.'))).toBe('ok');
  });
  it('rejects an invented percent', () => expect(reason(check('Sales grew 45% last year.'))).toContain('figure'));
  it('rejects an invented currency amount', () => expect(reason(check('It raised $9 million.'))).toContain('figure'));
  it('rejects a scale mismatch', () => expect(reason(check('It raised $5 billion.'))).toContain('figure'));
  it('rejects an unsupplied integer above 10 and an unsupplied year', () => {
    expect(reason(check('About 25 firms joined.'))).toContain('figure');
    expect(reason(check('It started in 1987.'))).toContain('figure');
  });
  it('does not treat names like H100 or 5G as figures', () => expect(reason(check('The H100 and 5G are named.'))).toBe('ok'));
  it('still rejects 50% for non-news kinds', () => {
    const long = { ...raw('Half, or 50%, agree.'), bodyHtml: `<h2>One</h2><p>${filler(45)} Half, or 50%, agree.</p><h2>Two</h2><p>${filler(3)}</p>` };
    expect(reason(checkDraft(long, { kind: 'explainer' }))).toBe('contains statistics');
  });
});
describe('news quotes, links and testimonials', () => {
  it('rejects a long invented quote and accepts a short verbatim one', () => {
    expect(reason(check('The CEO said "we will change the whole industry forever"'))).toContain('quote');
    expect(reason(check('The firm plans to "build chips"'))).toBe('ok');
    expect(reason(check('They said "plans a 2029 launch in 40 cities" today.'))).toBe('ok');
  });
  it('rejects quote-dash-name testimonials', () => expect(reason(check('"This was the best tool ever made" - Priya'))).not.toBe('ok'));
  it('rejects model supplied links', () => {
    expect(reason(check('Read <a href="https://techcrunch.com/x">this</a>.'))).toBe('contains a link');
    expect(reason(check('See https://techcrunch.com/x now.'))).toBe('contains a link');
  });
  it('rejects study phrasing', () => expect(reason(check('Studies show that chips matter.'))).toBe('cites studies or surveys'));
  it('uses a lower word minimum for news', () => {
    const short = { title: 'Acme chip funding explained', excerpt: 'x', bodyHtml: `<h2>One</h2><p>${filler(28)}</p><h2>Two</h2><p>${filler(2)}</p>` };
    expect(reason(checkDraft(short, { kind: 'news_ai', sourceText: SOURCE, now: NOW }))).toBe('ok');
    expect(reason(checkDraft(short, { kind: 'explainer' }))).toBe('body is too short');
  });
});
describe('assertOnlySourceLinks', () => {
  const url = 'https://techcrunch.com/a?x=1&y=2';
  it('accepts exact urls (with &amp;) and rejects others', () => {
    expect(assertOnlySourceLinks('<p><a href="https://techcrunch.com/a?x=1&amp;y=2" rel="x">t</a></p>', [url])).toBe(true);
    expect(assertOnlySourceLinks('<a href="https://evil.example.com/">t</a>', [url])).toBe(false);
    expect(assertOnlySourceLinks('<a href="https://techcrunch.com/a">t</a>', [url])).toBe(false);
    expect(assertOnlySourceLinks('<p>no links</p>', [])).toBe(true);
  });
});
describe('unsupportedNames', () => {
  it('lists capitalised names missing from the sources', () => {
    expect(unsupportedNames('Today Acme met Zorblax Corp and Initech in a deal.', SOURCE)).toEqual(['Zorblax Corp', 'Initech']);
  });
});
describe('news length', () => {
  const thin = (n) => ({ ...raw(), bodyHtml: `<h2>What happened</h2><p>${'word '.repeat(n)}</p><h2>Why it matters for students</h2><p>Short note.</p>` });
  it('reports measured length against the news minimum', () => {
    const r = checkDraft(thin(150), { kind: 'news_tech', sourceText: SOURCE, now: NOW });
    expect(r).toMatchObject({ ok: false, tooShort: true, minWords: 220 });
    expect(r.reason).toMatch(/^body is too short \(\d+ of 220 words\)$/);
  });
  it('accepts a 260-word news explainer and keeps the study minimum at 450', () => {
    expect(checkDraft(thin(255), { kind: 'news_tech', sourceText: SOURCE, now: NOW }).ok).toBe(true);
    expect(checkDraft(thin(255), { kind: 'explainer' }).reason).toBe('body is too short');
  });
});
