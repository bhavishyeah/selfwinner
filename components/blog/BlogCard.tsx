import React from 'react';
import { Link } from 'react-router-dom';
import type { BlogPostSummary } from '../../services/blogService';
import { formatPostDate } from '../../seo/blogMeta';

const BlogCard: React.FC<{ post: BlogPostSummary }> = ({ post }) => (
  <article className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md">
    {post.coverImageUrl && (
      <Link to={`/blog/${post.slug}`} tabIndex={-1} aria-hidden="true">
        <img src={post.coverImageUrl} alt="" loading="lazy" className="h-48 w-full object-cover" />
      </Link>
    )}
    <div className="flex flex-1 flex-col p-5">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        {formatPostDate(post.publishedAt)} · {post.readingMinutes} min read
      </p>
      <h2 className="mt-2 text-xl font-bold text-slate-900">
        <Link to={`/blog/${post.slug}`} className="hover:text-primary">
          {post.title}
        </Link>
      </h2>
      {post.excerpt && <p className="mt-2 flex-1 text-sm text-slate-600">{post.excerpt}</p>}
      {post.tags.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {post.tags.map((tag) => (
            <Link key={tag} to={`/blog/tag/${tag}`} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200">
              {tag}
            </Link>
          ))}
        </div>
      )}
    </div>
  </article>
);

export default BlogCard;
