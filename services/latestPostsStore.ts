// Build-time hand-off for the homepage "Latest from the blog" block.
// scripts/prerender.mjs gives the newest posts to entry-server.tsx, which stores them here before
// renderToString. In the browser nothing sets them, so the list starts empty and the block fetches.
export interface LatestPost {
  slug: string;
  title: string;
  excerpt?: string;
  publishedAt?: string;
  readingMinutes?: number;
}
let buildTimePosts: LatestPost[] = [];
export const setBuildTimePosts = (posts: LatestPost[]): void => {
  buildTimePosts = Array.isArray(posts) ? posts : [];
};
export const getBuildTimePosts = (): LatestPost[] => buildTimePosts;
