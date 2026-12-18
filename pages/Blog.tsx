import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import Seo from '../components/Seo';
import GoogleAd from '../components/GoogleAd';
import BlogCard from '../components/blog/BlogCard';
import { blogListMeta } from '../seo/blogMeta';
import { BlogListData, clearBlogData, errorMessage, getPosts, readBlogData } from '../services/blogService';

const PAGE_SIZE = 10;

const Blog: React.FC = () => {
  const { tag = '' } = useParams();
  const [searchParams] = useSearchParams();
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  const key = `${tag}|${page}`;

  // Data written into the page by the server function, used once for the first render.
  const initial = useRef(readBlogData<BlogListData>('list', { page, tag }));
  const [state, setState] = useState<{ key: string; data: BlogListData | null; error: string }>({
    key: initial.current ? key : '',
    data: initial.current,
    error: ''
  });

  useEffect(() => {
    clearBlogData();
  }, []);

  useEffect(() => {
    if (state.key === key && state.data) return;
    let cancelled = false;
    getPosts({ page, limit: PAGE_SIZE, tag: tag || undefined })
      .then((data) => !cancelled && setState({ key, data, error: '' }))
      .catch((err) => !cancelled && setState({ key, data: null, error: errorMessage(err, 'Could not load posts') }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const ready = state.key === key;
  const data = ready ? state.data : null;
  const meta = blogListMeta({ tag, page, total: data?.total ?? 0 });
  const base = tag ? `/blog/tag/${tag}` : '/blog';
  const pageLink = (p: number) => (p > 1 ? `${base}?page=${p}` : base);

  return (
    <div className="mx-auto max-w-6xl px-4 py-12">
      <Seo pageKey={tag ? 'blogTag' : 'blog'} title={meta.title} description={meta.description} robots={meta.robots} canonical={meta.canonical} />
      <header className="mb-10">
        <h1 className="text-4xl font-extrabold text-slate-900">{tag ? `Posts tagged "${tag}"` : 'Blog'}</h1>
        {tag && (
          <p className="mt-2 text-sm">
            <Link to="/blog" className="text-primary hover:underline">All posts</Link>
          </p>
        )}
      </header>

      {!ready && <p className="text-slate-500">Loading posts...</p>}
      {ready && state.error && (
        <div role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{state.error}</div>
      )}
      {data && data.posts.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center text-slate-500">
          No posts yet. Check back soon.
        </p>
      )}
      {data && data.posts.length > 0 && (
        <>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {data.posts.map((post) => (
              <BlogCard key={post.slug} post={post} />
            ))}
          </div>
          <GoogleAd eligible={data.posts.length >= 3} />
          {data.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-10 flex items-center justify-between text-sm font-semibold">
              {data.page > 1 ? (
                <Link to={pageLink(data.page - 1)} rel="prev" className="rounded-lg border border-slate-200 bg-white px-4 py-2 hover:bg-slate-50">Newer posts</Link>
              ) : (
                <span />
              )}
              <span className="text-slate-500">Page {data.page} of {data.totalPages}</span>
              {data.page < data.totalPages ? (
                <Link to={pageLink(data.page + 1)} rel="next" className="rounded-lg border border-slate-200 bg-white px-4 py-2 hover:bg-slate-50">Older posts</Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
};

export default Blog;
