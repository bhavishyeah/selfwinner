import React from 'react';

export const ARTICLE_CSS = `
.sw-article { color: #1e293b; font-size: 1.0625rem; line-height: 1.75; overflow-wrap: anywhere; }
.sw-article > * + * { margin-top: 1.1em; }
.sw-article h2 { font-size: 1.6rem; font-weight: 800; line-height: 1.25; margin-top: 1.8em; color: #0f172a; }
.sw-article h3 { font-size: 1.3rem; font-weight: 700; line-height: 1.3; margin-top: 1.6em; color: #0f172a; }
.sw-article h4 { font-size: 1.1rem; font-weight: 700; margin-top: 1.4em; color: #0f172a; }
.sw-article a { color: #2563eb; text-decoration: underline; }
.sw-article ul { list-style: disc; padding-left: 1.5em; }
.sw-article ol { list-style: decimal; padding-left: 1.5em; }
.sw-article li + li { margin-top: 0.35em; }
.sw-article blockquote { border-left: 4px solid #cbd5e1; padding-left: 1em; color: #475569; font-style: italic; }
.sw-article pre { background: #0f172a; color: #e2e8f0; padding: 1em; border-radius: 0.75rem; overflow-x: auto; font-size: 0.9rem; }
.sw-article code { background: #f1f5f9; padding: 0.1em 0.35em; border-radius: 0.25rem; font-size: 0.92em; }
.sw-article pre code { background: transparent; padding: 0; }
.sw-article img { max-width: 100%; height: auto; border-radius: 0.75rem; margin-left: auto; margin-right: auto; }
.sw-article hr { border: 0; border-top: 1px solid #e2e8f0; margin: 2em 0; }
.sw-article figcaption { font-size: 0.875rem; color: #64748b; text-align: center; }
`;

interface ArticleBodyProps {
  // Sanitized HTML from the API (the server allow-list). Never pass any other string here.
  html: string;
}

// The one place where API-sanitized post HTML is rendered.
const ArticleBody: React.FC<ArticleBodyProps> = ({ html }) => (
  <>
    <style>{ARTICLE_CSS}</style>
    <div className="sw-article" dangerouslySetInnerHTML={{ __html: html }} />
  </>
);

export default ArticleBody;
