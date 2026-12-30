import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import authService from '../../services/authService';
import ArticleBody from '../../components/blog/ArticleBody';
import {
  AdminBlogInput,
  AdminBlogPost,
  createAdminBlogPost,
  deleteAdminBlogPost,
  errorMessage,
  getAdminBlogPost,
  getAdminBlogPosts,
  previewAdminBlogBody,
  publishAdminBlogPost,
  unpublishAdminBlogPost,
  updateAdminBlogPost,
  uploadBlogImage
} from '../../services/blogService';

// TipTap is only downloaded when the editor opens.
const RichTextEditor = React.lazy(() => import('../../components/blog/RichTextEditor'));

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'published', label: 'Published' },
  { value: 'scheduled', label: 'Scheduled' }
];

const STATE_STYLE: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700',
  published: 'bg-emerald-100 text-emerald-700',
  scheduled: 'bg-amber-100 text-amber-700'
};

// Same text the backend writes at the top of AI drafts and refuses to publish (backend/utils/reviewerNote.js).
export const hasReviewerNote = (html: string): boolean => /REVIEWER\s+NOTE\s*\(delete\s+before\s+publishing\)/i.test(html || '');
export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/, '');

const normalizeTag = (text: string): string => slugify(text).slice(0, 40).replace(/-+$/, '');

const toLocalInput = (iso: string | null): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

interface FormState {
  title: string;
  slug: string;
  slugTouched: boolean;
  excerpt: string;
  bodyHtml: string;
  tags: string[];
  seoTitle: string;
  seoDescription: string;
  authorName: string;
  coverMediaId: string | null;
  coverImageUrl: string | null;
}

const emptyForm = (): FormState => ({
  title: '',
  slug: '',
  slugTouched: false,
  excerpt: '',
  bodyHtml: '',
  tags: [],
  seoTitle: '',
  seoDescription: '',
  authorName: String((authService.getStoredUser() as any)?.name || ''),
  coverMediaId: null,
  coverImageUrl: null
});

const formFromPost = (post: AdminBlogPost): FormState => ({
  title: post.title,
  slug: post.slug,
  slugTouched: true,
  excerpt: post.excerpt || '',
  bodyHtml: post.bodyHtml || '',
  tags: post.tags || [],
  seoTitle: post.seoTitle || '',
  seoDescription: post.seoDescription || '',
  authorName: post.authorName || '',
  coverMediaId: post.coverMediaId,
  coverImageUrl: post.coverImageUrl
});

const payloadFromForm = (form: FormState, creating: boolean): AdminBlogInput => ({
  title: form.title,
  ...(creating ? (form.slug ? { slug: form.slug } : {}) : { slug: form.slug }),
  excerpt: form.excerpt,
  bodyHtml: form.bodyHtml,
  tags: form.tags,
  seoTitle: form.seoTitle,
  seoDescription: form.seoDescription,
  // Left out when blank so the server keeps its default (the signed-in admin).
  ...(form.authorName.trim() ? { authorName: form.authorName } : {}),
  coverMediaId: form.coverMediaId
});

const inputClass = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
const btnClass = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const primaryBtn = 'rounded-lg bg-purple-600 px-3 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-50';

const Counter: React.FC<{ value: string; max: number }> = ({ value, max }) => (
  <span className={`text-xs ${value.length > max ? 'text-rose-600' : 'text-slate-400'}`}>{value.length}/{max}</span>
);

// ---------------------------------------------------------------- list

const PostList: React.FC<{ onNew: () => void; onEdit: (id: string) => void; refreshKey: number }> = ({ onNew, onEdit, refreshKey }) => {
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ posts: AdminBlogPost[]; totalPages: number; total: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    getAdminBlogPosts({ search: appliedSearch || undefined, status: status || undefined, page, limit: 20 })
      .then((result) => !cancelled && setData(result))
      .catch((err) => !cancelled && setError(errorMessage(err, 'Could not load posts')));
    return () => {
      cancelled = true;
    };
  }, [appliedSearch, status, page, refreshKey]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <form
          className="flex min-w-0 flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedSearch(search.trim());
          }}
        >
          <input aria-label="Search posts" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by title" className={inputClass} />
          <button type="submit" className={btnClass}>Search</button>
        </form>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value);
          }}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        <button type="button" onClick={onNew} className={primaryBtn}>New post</button>
      </div>

      {error && <div role="alert" className="mb-3 rounded-lg bg-rose-100 px-4 py-3 text-sm text-rose-700">{error}</div>}
      {!data && !error && <p className="text-sm text-slate-500">Loading posts...</p>}
      {data && data.posts.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No posts found.</p>}
      {data && data.posts.length > 0 && (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-3">Title</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {data.posts.map((post) => (
                <tr key={post.id} className="border-t border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-900">{post.title}</td>
                  <td className="py-2 pr-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE_STYLE[post.state]}`}>{post.state}</span>
                  </td>
                  <td className="py-2 pr-3 text-slate-500">{new Date(post.publishedAt || post.updatedAt).toLocaleString()}</td>
                  <td className="py-2 text-right">
                    <button type="button" onClick={() => onEdit(post.id)} className={btnClass} aria-label={`Edit ${post.title}`}>Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className={btnClass}>Previous</button>
          <span className="text-slate-500">Page {page} of {data.totalPages}</span>
          <button type="button" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)} className={btnClass}>Next</button>
        </div>
      )}
    </div>
  );
};

// -------------------------------------------------------------- editor

const PostEditor: React.FC<{ postId: string | null; onClose: (changed: boolean) => void }> = ({ postId: initialId, onClose }) => {
  const [postId, setPostId] = useState<string | null>(initialId);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [postState, setPostState] = useState<'draft' | 'published' | 'scheduled'>('draft');
  const [loading, setLoading] = useState(Boolean(initialId));
  const [loadKey, setLoadKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [preview, setPreview] = useState<{ html: string } | null>(null);
  const changed = useRef(false);

  // Latest values for the autosave timer and the save handlers.
  const latest = useRef({ form, postId, dirty, busy, postState });
  latest.current = { form, postId, dirty, busy, postState };

  useEffect(() => {
    if (!initialId) return;
    let cancelled = false;
    getAdminBlogPost(initialId)
      .then((post) => {
        if (cancelled) return;
        setForm(formFromPost(post));
        setPostState(post.state);
        setScheduleAt(post.state === 'scheduled' ? toLocalInput(post.publishedAt) : '');
        setLoadKey((k) => k + 1);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err, 'Could not load this post'));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialId]);

  const update = (patch: Partial<FormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setDirty(true);
    setMessage('');
  };

  const onTitle = (title: string) => {
    // The slug follows the title until it is edited by hand (or the post exists).
    const patch: Partial<FormState> = { title };
    if (!form.slugTouched && !postId) patch.slug = slugify(title);
    update(patch);
  };

  const addTag = (raw: string) => {
    const tag = normalizeTag(raw);
    if (!tag) return;
    if (form.tags.includes(tag)) return;
    if (form.tags.length >= 5) {
      setError('A post can have at most 5 tags');
      return;
    }
    setError('');
    update({ tags: [...form.tags, tag] });
  };

  // Saves the form; returns the saved post, or null when it failed.
  const save = useCallback(async (): Promise<AdminBlogPost | null> => {
    const { form: current, postId: id } = latest.current;
    if (!current.title.trim()) {
      setError('Add a title first');
      return null;
    }
    try {
      const saved = id ? await updateAdminBlogPost(id, payloadFromForm(current, false)) : await createAdminBlogPost(payloadFromForm(current, true));
      setPostId(saved.id);
      setPostState(saved.state);
      setForm((prev) => ({ ...prev, slug: saved.slug, slugTouched: true }));
      setDirty(false);
      changed.current = true;
      return saved;
    } catch (err) {
      setError(errorMessage(err, 'Could not save the post'));
      return null;
    }
  }, []);

  const run = async (action: () => Promise<string | null>) => {
    if (latest.current.busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const done = await action();
      if (done) setMessage(done);
    } finally {
      setBusy(false);
    }
  };

  const onSave = () =>
    run(async () => ((await save()) ? (latest.current.postState === 'draft' ? 'Draft saved' : 'Post updated') : null));

  const publishWith = async (publishAt?: string) => {
    const saved = await save();
    if (!saved) return null;
    try {
      const published = await publishAdminBlogPost(saved.id, publishAt);
      setPostState(published.state);
      setScheduleAt(published.state === 'scheduled' ? toLocalInput(published.publishedAt) : '');
      changed.current = true;
      return published.state === 'scheduled' ? 'Post scheduled' : 'Post published';
    } catch (err) {
      setError(errorMessage(err, 'Could not publish the post'));
      return null;
    }
  };

  const onPublishNow = () => run(() => publishWith(postState === 'scheduled' ? new Date().toISOString() : undefined));

  const onSchedule = () =>
    run(async () => {
      const when = new Date(scheduleAt);
      if (!scheduleAt || Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        setError('Pick a date and time in the future to schedule the post');
        return null;
      }
      return publishWith(when.toISOString());
    });

  const onUnpublish = () =>
    run(async () => {
      if (!latest.current.postId) return null;
      try {
        const saved = latest.current.dirty ? await save() : true;
        if (!saved) return null;
        const post = await unpublishAdminBlogPost(latest.current.postId);
        setPostState(post.state);
        setScheduleAt('');
        changed.current = true;
        return 'Post moved back to drafts';
      } catch (err) {
        setError(errorMessage(err, 'Could not unpublish the post'));
        return null;
      }
    });

  const onDelete = () =>
    run(async () => {
      if (!postId) return null;
      if (!window.confirm(`Delete "${form.title || 'this post'}"? This cannot be undone.`)) return null;
      try {
        await deleteAdminBlogPost(postId);
        onClose(true);
      } catch (err) {
        setError(errorMessage(err, 'Could not delete the post'));
      }
      return null;
    });

  const onPreview = () =>
    run(async () => {
      try {
        const result = await previewAdminBlogBody(form.bodyHtml);
        setPreview({ html: result.bodyHtml });
      } catch (err) {
        setError(errorMessage(err, 'Could not build the preview'));
      }
      return null;
    });

  const uploadForEditor = async (file: File) => uploadBlogImage(file);

  const onCover = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const media = await uploadBlogImage(file);
      update({ coverMediaId: media.id, coverImageUrl: media.url });
    } catch (err) {
      setError(errorMessage(err, 'Image upload failed'));
    }
  };

  const onBack = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    onClose(changed.current);
  };

  // Autosave: a draft that already exists is saved 3 seconds after the last change.
  useEffect(() => {
    if (!dirty || !postId || postState !== 'draft') return;
    const timer = setTimeout(async () => {
      const now = latest.current;
      if (!now.dirty || now.busy || !now.postId || now.postState !== 'draft') return;
      if (await save()) setMessage('Draft autosaved');
    }, 3000);
    return () => clearTimeout(timer);
  }, [form, dirty, postId, postState, save]);

  if (loading) return <p className="text-sm text-slate-500">Loading post...</p>;

  const live = postState === 'published';
  const scheduled = postState === 'scheduled';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className={btnClass}>Back to posts</button>
        {postId && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE_STYLE[postState]}`}>{postState}</span>}
        {dirty && <span className="text-xs text-slate-400">Unsaved changes</span>}
      </div>

      {error && <div role="alert" className="rounded-lg bg-rose-100 px-4 py-3 text-sm text-rose-700">{error}</div>}
      {message && <div role="status" className="rounded-lg bg-emerald-100 px-4 py-3 text-sm text-emerald-700">{message}</div>}

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
        <div>
          <label htmlFor="blog-title" className="mb-1 block text-sm font-medium text-slate-700">Title</label>
          <input id="blog-title" value={form.title} maxLength={200} onChange={(e) => onTitle(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="blog-slug" className="mb-1 block text-sm font-medium text-slate-700">Slug (the address of the post)</label>
          <input
            id="blog-slug"
            value={form.slug}
            maxLength={120}
            onChange={(e) => update({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'), slugTouched: true })}
            className={inputClass}
          />
          <p className="mt-1 text-xs text-slate-400">/blog/{form.slug || 'your-post'}{live || scheduled ? ' (changing the slug of a published post breaks its old link)' : ''}</p>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="blog-excerpt" className="mb-1 block text-sm font-medium text-slate-700">Excerpt</label>
            <Counter value={form.excerpt} max={320} />
          </div>
          <textarea id="blog-excerpt" rows={2} value={form.excerpt} onChange={(e) => update({ excerpt: e.target.value })} className={inputClass} />
        </div>

        <div>
          <span className="mb-1 block text-sm font-medium text-slate-700">Cover image</span>
          <div className="flex flex-wrap items-center gap-3">
            {form.coverImageUrl && <img src={form.coverImageUrl} alt="Cover" className="h-16 w-24 rounded-lg object-cover" />}
            <input type="file" aria-label="Cover image" accept="image/jpeg,image/png,image/webp,image/gif" onChange={onCover} className="min-w-0 max-w-full text-sm" />
            {form.coverMediaId && (
              <button type="button" onClick={() => update({ coverMediaId: null, coverImageUrl: null })} className={btnClass}>Remove</button>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="blog-tags" className="mb-1 block text-sm font-medium text-slate-700">Tags (up to 5, press Enter to add)</label>
          <div className="mb-2 flex flex-wrap gap-2">
            {form.tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                {tag}
                <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => update({ tags: form.tags.filter((t) => t !== tag) })}>×</button>
              </span>
            ))}
          </div>
          <input
            id="blog-tags"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag(tagInput);
                setTagInput('');
              }
            }}
            onBlur={() => {
              if (tagInput.trim()) addTag(tagInput);
              setTagInput('');
            }}
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="blog-seo-title" className="mb-1 block text-sm font-medium text-slate-700">Meta title</label>
              <Counter value={form.seoTitle} max={70} />
            </div>
            <input id="blog-seo-title" value={form.seoTitle} onChange={(e) => update({ seoTitle: e.target.value })} className={inputClass} />
          </div>
          <div>
            <label htmlFor="blog-author" className="mb-1 block text-sm font-medium text-slate-700">Author name</label>
            <input id="blog-author" value={form.authorName} maxLength={80} onChange={(e) => update({ authorName: e.target.value })} className={inputClass} />
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="blog-seo-description" className="mb-1 block text-sm font-medium text-slate-700">Meta description</label>
            <Counter value={form.seoDescription} max={170} />
          </div>
          <textarea id="blog-seo-description" rows={2} value={form.seoDescription} onChange={(e) => update({ seoDescription: e.target.value })} className={inputClass} />
        </div>

        <div>
          <span className="mb-1 block text-sm font-medium text-slate-700">Body</span>
          {hasReviewerNote(form.bodyHtml) && (
            <div role="status" className="mb-2 rounded-lg bg-amber-100 px-4 py-3 text-sm text-amber-800">
              This draft still has the REVIEWER NOTE block. Delete it before publishing.
            </div>
          )}
          <Suspense fallback={<div className="rounded-lg border border-slate-200 p-4 text-sm text-slate-500">Loading editor...</div>}>
            <RichTextEditor
              key={`${initialId || 'new'}-${loadKey}`}
              value={form.bodyHtml}
              onChange={(html) => update({ bodyHtml: html })}
              onUploadImage={uploadForEditor}
              onError={setError}
            />
          </Suspense>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-white p-5">
        <button type="button" onClick={onSave} disabled={busy} className={btnClass}>{live || scheduled ? 'Update' : 'Save draft'}</button>
        <button type="button" onClick={onPreview} disabled={busy} className={btnClass}>Preview</button>
        {!live && <button type="button" onClick={onPublishNow} disabled={busy} className={primaryBtn}>Publish now</button>}
        {(live || scheduled) && <button type="button" onClick={onUnpublish} disabled={busy} className={btnClass}>Unpublish</button>}
        {!live && (
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="blog-schedule" className="block text-xs font-medium text-slate-500">Schedule for</label>
              <input id="blog-schedule" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <button type="button" onClick={onSchedule} disabled={busy} className={btnClass}>Schedule</button>
          </div>
        )}
        {postId && <button type="button" onClick={onDelete} disabled={busy} className="ml-auto rounded-lg border border-rose-200 bg-white px-3 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Delete</button>}
      </div>

      {preview && (
        <div className="max-w-full overflow-x-auto break-words rounded-xl border border-slate-200 bg-white p-6" aria-label="Preview">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Preview (as sanitized by the server)</p>
            <button type="button" onClick={() => setPreview(null)} className={btnClass}>Close preview</button>
          </div>
          <h1 className="mb-4 text-3xl font-extrabold text-slate-900">{form.title || 'Untitled'}</h1>
          <ArticleBody html={preview.html} />
        </div>
      )}
    </div>
  );
};

// --------------------------------------------------------------- shell

const AdminBlog: React.FC = () => {
  const [mode, setMode] = useState<{ view: 'list' } | { view: 'edit'; id: string | null }>({ view: 'list' });
  const [refreshKey, setRefreshKey] = useState(0);

  if (mode.view === 'edit') {
    return (
      <PostEditor
        key={mode.id || 'new'}
        postId={mode.id}
        onClose={(changed) => {
          if (changed) setRefreshKey((k) => k + 1);
          setMode({ view: 'list' });
        }}
      />
    );
  }
  return <PostList refreshKey={refreshKey} onNew={() => setMode({ view: 'edit', id: null })} onEdit={(id) => setMode({ view: 'edit', id })} />;
};

export default AdminBlog;
