import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Seo from '../components/Seo';
import ArticleBody from '../components/blog/ArticleBody';
import GoogleAd from '../components/GoogleAd';
import BlogCard from '../components/blog/BlogCard';
import { blogPostMeta, formatPostDate } from '../seo/blogMeta';
import { BlogPostData, clearBlogData, errorMessage, getPost, readBlogData } from '../services/blogService';

const countWords = (html: string) => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;

type State = { slug: string; data: BlogPostData | null; notFound: boolean; error: string };

const BlogPost: React.FC = () => {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const initial = useRef(readBlogData<BlogPostData>('post', { slug }));
  const [state, setState] = useState<State>({ slug: initial.current ? slug : '', data: initial.current, notFound: false, error: '' });

  useEffect(() => {
    clearBlogData();
  }, []);

  useEffect(() => {
    if (state.slug === slug && state.data) return;
    let cancelled = false;
    getPost(slug)
      .then((data) => !cancelled && setState({ slug, data, notFound: false, error: '' }))
      .catch((err) => {
        if (cancelled) return;
        const redirectTo = err?.response?.data?.redirectTo;
        if (err?.response?.status === 404 && typeof redirectTo === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(redirectTo) && redirectTo !== slug) {
          // The post was renamed: follow it to the current address.
          navigate(`/blog/${redirectTo}`, { replace: true });
        } else if (err?.response?.status === 404) setState({ slug, data: null, notFound: true, error: '' });
        else setState({ slug, data: null, notFound: false, error: errorMessage(err, 'Could not load this post') });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  if (state.slug !== slug) {
    return <div className="mx-auto max-w-3xl px-4 py-16 text-slate-500">Loading post...</div>;
  }

  if (state.notFound) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 text-center">
        <Seo pageKey="notFound" />
        <p className="mb-3 text-sm font-bold uppercase tracking-wider text-primary">Error 404</p>
        <h1 className="mb-3 text-3xl font-extrabold text-slate-900">Post not found</h1>
        <p className="mb-8 text-slate-500">This post does not exist or is not published.</p>
        <Link to="/blog" className="rounded-xl bg-primary px-6 py-3 text-sm font-bold text-white hover:opacity-90">Back to the blog</Link>
      </div>
    );
  }

  if (!state.data) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <Seo pageKey="notFound" />
        <div role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{state.error || 'Could not load this post'}</div>
      </div>
    );
  }

  const { post, related } = state.data;
  const meta = blogPostMeta(post);

  return (
    <div className="mx-auto max-w-3xl px-4 py-12">
      <Seo pageKey="blogPost" title={meta.title} description={meta.description} robots={meta.robots} canonical={meta.canonical} ogType="article" ogImage={meta.ogImage} />
      <article>
        <nav aria-label="Breadcrumb" className="mb-6 text-sm">
          <Link to="/blog" className="text-primary hover:underline">Blog</Link>
        </nav>
        <header className="mb-8">
          <h1 className="text-4xl font-extrabold leading-tight text-slate-900">{post.title}</h1>
          <p className="mt-3 text-sm text-slate-500">
            By {post.authorName} · <time dateTime={post.publishedAt}>{formatPostDate(post.publishedAt)}</time> · {post.readingMinutes} min read
          </p>
        </header>
        {post.coverImageUrl && <img src={post.coverImageUrl} alt="" className="mb-8 max-h-96 w-full rounded-2xl object-cover" />}
        <ArticleBody html={post.bodyHtml} />
        {post.tags.length > 0 && (
          <div className="mt-10 flex flex-wrap gap-2">
            {post.tags.map((tag) => (
              <Link key={tag} to={`/blog/tag/${tag}`} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200">
                {tag}
              </Link>
            ))}
          </div>
        )}
      </article>
      <GoogleAd eligible={countWords(post.bodyHtml) >= 300} />
      {related.length > 0 && (
        <section className="mt-16" aria-labelledby="related-heading">
          <h2 id="related-heading" className="mb-6 text-2xl font-bold text-slate-900">Related posts</h2>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            {related.map((item) => (
              <BlogCard key={item.slug} post={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

export default BlogPost;
