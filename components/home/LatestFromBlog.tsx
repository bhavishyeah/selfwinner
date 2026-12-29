import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getPosts } from '../../services/blogService';
import { getBuildTimePosts, type LatestPost } from '../../services/latestPostsStore';
import { formatPostDate } from '../../seo/blogMeta';

// Homepage block with crawlable links to the newest posts. The prerendered HTML carries the list from
// build time; in the browser it is refreshed from the API. It renders nothing when there are no posts.
const LatestFromBlog: React.FC = () => {
  const [posts, setPosts] = useState<LatestPost[]>(() => getBuildTimePosts());

  useEffect(() => {
    let cancelled = false;
    getPosts({ page: 1, limit: 3 })
      .then((data) => {
        if (!cancelled && data.posts.length > 0) setPosts(data.posts.slice(0, 3));
      })
      .catch(() => {
        // Keep the build-time list.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (posts.length === 0) return null;
  return (
    <section data-latest-blog className="w-full px-4 md:px-8 py-12 md:py-16 flex justify-center bg-slate-50 border-t border-slate-200">
      <div className="w-full max-w-7xl mx-auto px-2 md:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-6 md:mb-8">
          <h2 className="text-2xl md:text-4xl font-heading tracking-tight text-secondary">Latest from the blog</h2>
          <Link to="/blog" className="text-sm font-bold text-primary hover:underline">
            Read all posts
          </Link>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
          {posts.slice(0, 3).map((post) => (
            <article key={post.slug} className="min-w-0 rounded-2xl border border-slate-100 bg-white p-5 shadow-lg flex flex-col">
              {post.publishedAt && formatPostDate(post.publishedAt) && (
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{formatPostDate(post.publishedAt)}</p>
              )}
              <h3 className="mt-2 text-lg font-bold text-secondary break-words">
                <Link to={`/blog/${post.slug}`} className="hover:text-primary">
                  {post.title}
                </Link>
              </h3>
              {post.excerpt && <p className="mt-2 text-sm text-slate-500 line-clamp-2 break-words">{post.excerpt}</p>}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
};

export default LatestFromBlog;
