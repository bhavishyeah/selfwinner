// Pure content guards for AI drafts.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { checkDraft } = require('../../services/autoBlogGuards');
const { countQuestions } = require('../../services/autoBlogPrompts');

const sentences = (n) =>
  Array.from({ length: n }, (_, i) => `Careful planning makes idea ${'x'.repeat(i % 3)} easier to follow for every student today.`).join(' ');
const html = ({ n = 70, extra = '', h3 = 0 } = {}) =>
  `<h2>First part</h2><p>${sentences(n)}</p>${extra}` +
  Array.from({ length: h3 }, (_, i) => `<h3>Question ${i + 1} (paraphrased): find the value</h3><ol><li>Step one.</li></ol>`).join('') +
  `<h2>Second part</h2><p>${sentences(10)}</p>`;
const raw = (over = {}) => ({ title: 'A clear helpful title here', excerpt: 'Short excerpt.', bodyHtml: html(), tags: ['Study Skills'], ...over });
const reason = (r) => (r.ok ? 'ok' : r.reason);

describe('checkDraft', () => {
  it('accepts a good explainer and returns a cleaned draft', () => {
    const r = checkDraft(raw(), { kind: 'explainer' });
    expect(r.ok).toBe(true);
    expect(r.draft.title).toBe('A clear helpful title here');
    expect(r.draft.tags).toEqual(['study-skills']);
    expect(r.draft.wordCount).toBeGreaterThan(450);
  });

  it('rejects non-objects and missing fields', () => {
    expect(checkDraft(null, { kind: 'explainer' }).ok).toBe(false);
    expect(checkDraft({ title: 'A clear helpful title here' }, { kind: 'explainer' }).ok).toBe(false);
    expect(checkDraft({ bodyHtml: html() }, { kind: 'explainer' }).ok).toBe(false);
  });

  it('rejects bad title length, short body and missing h2', () => {
    expect(reason(checkDraft(raw({ title: 'Short' }), { kind: 'explainer' }))).toMatch(/title/);
    expect(reason(checkDraft(raw({ bodyHtml: html({ n: 5 }) }), { kind: 'explainer' }))).toMatch(/short/);
    expect(reason(checkDraft(raw({ bodyHtml: `<h2>One</h2><p>${sentences(80)}</p>` }), { kind: 'explainer' }))).toMatch(/h2/);
  });

  it('rejects links, AI talk, placeholders, lorem ipsum and code fences', () => {
    const cases = [
      '<p><a href="https://example.com">x</a></p>',
      '<p>See https://example.com now</p>',
      '<p>As an AI I cannot</p>',
      '<p>Hello [insert name] here</p>',
      '<p>Lorem ipsum dolor</p>',
      '<p>```code```</p>'
    ];
    for (const extra of cases) expect(checkDraft(raw({ bodyHtml: html({ extra }) }), { kind: 'explainer' }).ok).toBe(false);
  });

  it('rejects invented statistics and study claims for explainers', () => {
    const cases = [
      '<p>About 70% of students fail.</p>',
      '<p>Nine out of 10 students agree.</p>',
      '<p>3 in 4 students struggle.</p>',
      '<p>Studies show that sleep helps.</p>',
      '<p>According to a recent survey, most agree.</p>'
    ];
    for (const extra of cases) expect(checkDraft(raw({ bodyHtml: html({ extra }) }), { kind: 'explainer' }).ok).toBe(false);
  });

  it('allows percentages in maths but still rejects study claims', () => {
    const ok = checkDraft(raw({ bodyHtml: html({ n: 40, h3: 2, extra: '<p>A price rises by 20% each year.</p>' }) }), { kind: 'class10_maths', questionCount: 2 });
    expect(ok.ok).toBe(true);
    const bad = checkDraft(raw({ bodyHtml: html({ n: 40, h3: 2, extra: '<p>Research shows this works.</p>' }) }), { kind: 'class10_maths', questionCount: 2 });
    expect(bad.ok).toBe(false);
  });

  it('rejects fake testimonials', () => {
    const cases = [
      '<p>As a student, I loved it.</p>',
      '<p>I scored full marks after this.</p>',
      '<p>My students always improve.</p>',
      '<p>"This helped me pass the exam easily" - Rahul</p>',
      '<p>Read our testimonials.</p>'
    ];
    for (const extra of cases) expect(checkDraft(raw({ bodyHtml: html({ extra }) }), { kind: 'explainer' }).ok).toBe(false);
  });

  it('applies the shorter minimum and the worked-solution rules to maths', () => {
    const short = html({ n: 25, h3: 2 });
    expect(checkDraft(raw({ bodyHtml: short }), { kind: 'explainer' }).ok).toBe(false);
    expect(checkDraft(raw({ bodyHtml: short }), { kind: 'class10_maths', questionCount: 2 }).ok).toBe(true);
    expect(reason(checkDraft(raw({ bodyHtml: short }), { kind: 'class10_maths', questionCount: 3 }))).toMatch(/worked/);
    const longQuote = `<blockquote><p>${sentences(6)}</p></blockquote>`;
    expect(reason(checkDraft(raw({ bodyHtml: html({ n: 30, h3: 2, extra: longQuote }) }), { kind: 'class10_maths', questionCount: 2 }))).toMatch(/blockquote/);
  });

  it('trims a long excerpt to 320 characters', () => {
    const r = checkDraft(raw({ excerpt: 'word '.repeat(200) }), { kind: 'explainer' });
    expect(r.ok).toBe(true);
    expect(r.draft.excerpt.length).toBeLessThanOrEqual(320);
  });
});

describe('countQuestions', () => {
  it('reads ranges and lists, capped at 4', () => {
    expect(countQuestions('Chapter 4 Exercise 4.1 questions 1-3')).toBe(3);
    expect(countQuestions('Ex 2.2 Q2 to Q5')).toBe(4);
    expect(countQuestions('questions 1, 2 and 3')).toBe(3);
    expect(countQuestions('Questions 1-10')).toBe(4);
    expect(countQuestions('whole chapter')).toBeNull();
  });
});
