'use strict';
// Prompt builders for the auto-blog. Pure functions: they return { system, prompt, schema } for geminiClient.generateJson.
// Kept ASCII only; any non-ASCII character must be written as a \u escape.

const KIND_LABEL = {
  explainer: 'a topic explainer',
  study_tip: 'a study tips article',
  subject: 'a subject explainer',
  class10_maths: 'worked solutions for a few Class 10 maths textbook questions'
};

const SHARED_RULES = [
  'Write in English only.',
  'Text post only: no images, no image placeholders, no pictures described as if shown.',
  'Do not state statistics, percentages, survey results or study findings unless the topic notes supply them.',
  'Do not write testimonials, reviews, invented people, or invented quotes. Do not write in the first person as a student, parent or teacher.',
  'Do not include any links or URLs.',
  'Do not mention that you are an AI and do not leave placeholders such as [insert ...].',
  'Output HTML in the "bodyHtml" field using only these tags: h2, h3, p, ul, ol, li, strong, em, blockquote. No markdown, no code fences, no inline styles, no h1.',
  'Use at least two h2 headings. Keep a friendly, clear tone for school and college students in India.'
];

const MATHS_RULES = [
  'This is a post of worked solutions for Class 10 maths questions. Cover only the questions named in the topic notes, at most 4.',
  'Use your own wording and your own worked steps. Never reproduce textbook text, textbook solved examples, or answer-key wording. Do not use blockquotes for question text.',
  'Paraphrase each question in one short line, under an h3 heading in the form "Question N (paraphrased): ...".',
  'After each heading give the worked solution as a numbered list (ol) with one step per item, and end with a line stating the final answer.',
  'Write maths in plain text: x^2, a/b, sqrt(25), pi. No LaTeX, no MathML.',
  'Finish with a short closing paragraph that says: Always check your answers with your textbook and teacher.',
  'Be careful and accurate: re-check every calculation before you answer.'
];

const ARTICLE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    excerpt: { type: 'STRING' },
    bodyHtml: { type: 'STRING' },
    tags: { type: 'ARRAY', items: { type: 'STRING' } }
  },
  required: ['title', 'excerpt', 'bodyHtml']
};

const SELF_CHECK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    consistent: { type: 'BOOLEAN' },
    issues: { type: 'ARRAY', items: { type: 'STRING' } }
  },
  required: ['consistent', 'issues']
};

const TOPIC_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    kind: { type: 'STRING' },
    notes: { type: 'STRING' }
  },
  required: ['title', 'kind']
};

// Number of questions the owner asked for in the notes (for example "Q1-Q4", "questions 2 to 5"), capped at 4.
// Returns null when the notes name no range.
const countQuestions = (notes) => {
  const text = String(notes || '');
  const range =
    /\bq(?:uestions?|s)?\.?\s*(\d+)\s*(?:-|to)\s*q?(\d+)/i.exec(text) || /\b(\d+)\s*(?:-|to)\s*(\d+)\b/i.exec(text);
  if (range) {
    const from = Number(range[1]);
    const to = Number(range[2]);
    if (to >= from) return Math.min(4, to - from + 1);
  }
  const list = /\bq(?:uestions?|s)?\.?\s*((?:\d+\s*(?:,|and|&)\s*)+\d+)/i.exec(text);
  if (list) return Math.min(4, list[1].split(/\D+/).filter(Boolean).length);
  return null;
};

const buildArticlePrompt = ({ title, kind, notes }) => {
  const maths = kind === 'class10_maths';
  const questionCount = maths ? countQuestions(notes) : null;
  const lengthRule = maths
    ? 'Length: about 400 to 900 words.'
    : 'Length: about 700 to 1100 words.';
  const lines = [
    `Write ${KIND_LABEL[kind] || 'an article'} for the SelfWinner student blog.`,
    `Topic: ${title}`,
    notes ? `Owner notes: ${notes}` : 'Owner notes: none.',
    lengthRule,
    maths && questionCount ? `Number of questions to solve: ${questionCount}.` : '',
    'Return JSON with: title (a clear title, 10 to 90 characters), excerpt (one or two sentences, at most 300 characters), bodyHtml, tags (up to 2 short lowercase topic tags).'
  ].filter(Boolean);
  const rules = maths ? [...SHARED_RULES, ...MATHS_RULES] : SHARED_RULES;
  return {
    system: `You write careful, original educational blog posts. Rules:\n- ${rules.join('\n- ')}`,
    prompt: lines.join('\n'),
    schema: ARTICLE_SCHEMA,
    questionCount
  };
};

// Second pass for maths drafts: solve each question independently and compare with the draft's final answers.
const buildSelfCheckPrompt = ({ title, notes, bodyHtml }) => ({
  system:
    'You are a strict maths checker for Class 10 solutions. Solve each question yourself first, then compare with the draft. Report only real mistakes.',
  prompt: [
    `Topic: ${title}`,
    notes ? `Notes: ${notes}` : '',
    'Draft (HTML):',
    String(bodyHtml || '').slice(0, 20000),
    'Return JSON: consistent (true only if every final answer matches your own) and issues (a list of short plain-text descriptions of each wrong or doubtful answer or step; empty when consistent).'
  ]
    .filter(Boolean)
    .join('\n'),
  schema: SELF_CHECK_SCHEMA
});

// One new topic that does not repeat the recent titles. Never class10_maths.
const buildTopicSuggestionPrompt = ({ recentTitles }) => ({
  system:
    'You suggest blog topics for SelfWinner, a platform for Indian school and college students. English only. Suggest evergreen topics that can be written without statistics or links.',
  prompt: [
    'Suggest one new blog topic.',
    'kind must be one of: explainer, study_tip, subject.',
    'notes: one short sentence describing the angle (at most 200 characters).',
    'Do not repeat or closely resemble any of these existing titles:',
    ...(recentTitles && recentTitles.length ? recentTitles.map((t) => `- ${t}`) : ['- (none yet)'])
  ].join('\n'),
  schema: TOPIC_SCHEMA
});

module.exports = {
  KIND_LABEL,
  SHARED_RULES,
  MATHS_RULES,
  ARTICLE_SCHEMA,
  SELF_CHECK_SCHEMA,
  TOPIC_SCHEMA,
  countQuestions,
  buildArticlePrompt,
  buildSelfCheckPrompt,
  buildTopicSuggestionPrompt
};
