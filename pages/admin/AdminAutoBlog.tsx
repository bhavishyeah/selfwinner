import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AutoBlogKind,
  AutoBlogNewsCategory,
  AutoBlogSettingsInput,
  AutoBlogRun,
  AutoBlogStatus,
  AutoBlogTopic,
  addAutoBlogTopic,
  deleteAutoBlogTopic,
  errorMessage,
  generateAutoBlogNow,
  getAutoBlogRuns,
  getAutoBlogStatus,
  getAutoBlogTopics,
  updateAutoBlogSettings
} from '../../services/autoBlogService';

const POLL_MS = 4000;

const KINDS: { value: AutoBlogKind; label: string }[] = [
  { value: 'explainer', label: 'Topic explainer' },
  { value: 'study_tip', label: 'Study tips' },
  { value: 'subject', label: 'Subject explainer' },
  { value: 'class10_maths', label: 'Class 10 maths solutions' }
];
const NEWS_CATEGORIES: { value: AutoBlogNewsCategory; label: string }[] = [
  { value: 'ai', label: 'AI' },
  { value: 'tech', label: 'Tech' },
  { value: 'info', label: 'Info' },
  { value: 'business', label: 'Business' },
  { value: 'trends', label: 'Trends' }
];
const newsKindLabel = (kind: string | null): string => {
  const match = NEWS_CATEGORIES.find((c) => `news_${c.value}` === kind);
  return match ? `${match.label} news` : '';
};
const kindLabel = (kind: string | null): string => KINDS.find((k) => k.value === kind)?.label || newsKindLabel(kind) || kind || '';
const isNewsRun = (kind: string | null): boolean => !!kind && kind.startsWith('news_');

const RUN_STYLE: Record<string, string> = {
  running: 'bg-amber-100 text-amber-700',
  succeeded: 'bg-emerald-100 text-emerald-700',
  failed: 'bg-rose-100 text-rose-700'
};

const inputClass = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
const btnClass = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const primaryBtn = 'rounded-lg bg-purple-600 px-3 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-50';

const formatTime = (iso: string | null): string => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

const AdminAutoBlog: React.FC = () => {
  const [status, setStatus] = useState<AutoBlogStatus | null>(null);
  const [topics, setTopics] = useState<AutoBlogTopic[]>([]);
  const [runs, setRuns] = useState<AutoBlogRun[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [limitInput, setLimitInput] = useState('3');
  const [newsMaxInput, setNewsMaxInput] = useState('1');
  const [newsCategory, setNewsCategory] = useState<AutoBlogNewsCategory>('ai');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<AutoBlogKind>('explainer');
  const [notes, setNotes] = useState('');
  const mounted = useRef(true);

  const loadRuns = useCallback(async () => {
    const [nextRuns, nextStatus] = await Promise.all([getAutoBlogRuns(30), getAutoBlogStatus()]);
    if (!mounted.current) return;
    setRuns(nextRuns);
    setStatus(nextStatus);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [nextStatus, nextTopics, nextRuns] = await Promise.all([
        getAutoBlogStatus(),
        getAutoBlogTopics('queued'),
        getAutoBlogRuns(30)
      ]);
      if (!mounted.current) return;
      setStatus(nextStatus);
      setLimitInput(String(nextStatus.settings.dailyLimit));
      setNewsMaxInput(String(nextStatus.settings.newsDailyMax ?? 1));
      setTopics(nextTopics);
      setRuns(nextRuns);
      setError('');
    } catch (err) {
      if (mounted.current) setError(errorMessage(err, 'Could not load auto-blog'));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    loadAll();
    return () => {
      mounted.current = false;
    };
  }, [loadAll]);

  const anyRunning = runs.some((run) => run.status === 'running') || !!status?.today.running;
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = setInterval(() => {
      loadRuns().catch((err) => mounted.current && setError(errorMessage(err, 'Could not refresh runs')));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [anyRunning, loadRuns]);

  const saveSettings = async (payload: AutoBlogSettingsInput) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const settings = await updateAutoBlogSettings(payload);
      if (!mounted.current) return;
      setStatus((prev) => (prev ? { ...prev, settings, today: { ...prev.today, limit: settings.dailyLimit } } : prev));
      setLimitInput(String(settings.dailyLimit));
      setNewsMaxInput(String(settings.newsDailyMax ?? 1));
    } catch (err) {
      setError(errorMessage(err, 'Could not save settings'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const saveLimit = () => {
    const value = Number(limitInput);
    if (!Number.isInteger(value) || value < 1 || value > 10) {
      setError('Daily limit must be a whole number from 1 to 10');
      return;
    }
    saveSettings({ dailyLimit: value });
  };

  const saveNewsMax = () => {
    const value = Number(newsMaxInput);
    if (!Number.isInteger(value) || value < 1 || value > 10) {
      setError('News drafts per day must be a whole number from 1 to 10');
      return;
    }
    saveSettings({ newsDailyMax: value });
  };
  const toggleNewsKind = (value: AutoBlogNewsCategory, on: boolean) => {
    const current = status?.settings.newsKinds ?? [];
    const next = on ? [...current.filter((k) => k !== value), value] : current.filter((k) => k !== value);
    saveSettings({ newsKinds: next });
  };
  const addTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const topic = await addAutoBlogTopic({ title: title.trim(), kind, notes: notes.trim() });
      if (!mounted.current) return;
      setTopics((prev) => [...prev, topic]);
      setTitle('');
      setNotes('');
    } catch (err) {
      setError(errorMessage(err, 'Could not add topic'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const removeTopic = async (id: string) => {
    setError('');
    try {
      await deleteAutoBlogTopic(id);
      if (mounted.current) setTopics((prev) => prev.filter((topic) => topic.id !== id));
    } catch (err) {
      setError(errorMessage(err, 'Could not delete topic'));
    }
  };

  const generateNow = async (category?: AutoBlogNewsCategory) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await (category ? generateAutoBlogNow(category) : generateAutoBlogNow());
      setNotice(result.message || 'Generation started');
      await loadAll();
    } catch (err) {
      setError(errorMessage(err, 'Could not start generation'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  if (!status && !error) return <div className="text-sm text-slate-500">Loading auto-blog...</div>;

  const settings = status?.settings;
  const limitReached = !!status && status.today.count >= status.today.limit;
  const mathsHint = kind === 'class10_maths';

  return (
    <div className="space-y-6">
      {error && <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
      {notice && <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</div>}

      {status && settings && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-bold text-slate-900">Auto-blog</h2>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${status.geminiConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
              {status.geminiConfigured ? 'Gemini configured' : 'Gemini not configured'}
            </span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${settings.paused ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
              {settings.paused ? 'Paused' : 'Running on schedule'}
            </span>
            <span className="text-xs text-slate-500">Today: {status.today.count}/{status.today.limit} drafts</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">Drafts are never published automatically. Review each one in the Blog section before publishing.</p>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <button type="button" className={btnClass} disabled={busy} onClick={() => saveSettings({ paused: !settings.paused })}>
              {settings.paused ? 'Resume' : 'Pause'}
            </button>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-sm font-medium text-slate-700">
                Daily limit
                <input
                  type="number"
                  min={1}
                  max={10}
                  className={`${inputClass} mt-1 w-24`}
                  value={limitInput}
                  onChange={(e) => setLimitInput(e.target.value)}
                />
              </label>
              <button type="button" className={btnClass} disabled={busy} onClick={saveLimit}>Save limit</button>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={settings.suggestTopics}
                disabled={busy}
                onChange={(e) => saveSettings({ suggestTopics: e.target.checked })}
              />
              Suggest topics when the queue is empty
            </label>
            <button type="button" className={primaryBtn} disabled={busy || limitReached || anyRunning || !status.geminiConfigured} onClick={() => generateNow()}>
              Generate now
            </button>
          </div>
          {limitReached && <p className="mt-2 text-xs text-amber-700">Daily limit reached. Generate now is available again tomorrow or after raising the limit.</p>}
        </div>
      )}

      {status && settings && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-base font-bold text-slate-900">News drafts</h3>
          <p className="mt-1 text-xs text-slate-500">
            Off by default. News drafts use RSS headlines from reputable outlets, list their sources in a reviewer note, and are never published automatically. Study posts are generated first each day.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            {NEWS_CATEGORIES.map((c) => (
              <label key={c.value} className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={(settings.newsKinds ?? []).includes(c.value)}
                  disabled={busy}
                  onChange={(e) => toggleNewsKind(c.value, e.target.checked)}
                />
                {c.label}
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-sm font-medium text-slate-700">
                News drafts per day (max)
                <input
                  type="number"
                  min={1}
                  max={10}
                  className={`${inputClass} mt-1 w-24`}
                  value={newsMaxInput}
                  onChange={(e) => setNewsMaxInput(e.target.value)}
                />
              </label>
              <button type="button" className={btnClass} disabled={busy} onClick={saveNewsMax}>Save news max</button>
            </div>
            <label className="text-sm font-medium text-slate-700">
              News category
              <select
                className={`${inputClass} mt-1`}
                value={newsCategory}
                onChange={(e) => setNewsCategory(e.target.value as AutoBlogNewsCategory)}
              >
                {NEWS_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
            <button
              type="button"
              className={primaryBtn}
              disabled={busy || limitReached || anyRunning || !status.geminiConfigured || !(settings.newsKinds ?? []).includes(newsCategory)}
              onClick={() => generateNow(newsCategory)}
            >
              Generate news now
            </button>
          </div>
        </div>
      )}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 text-base font-bold text-slate-900">Topic queue ({topics.length})</h3>
        <form onSubmit={addTopic} className="mb-4 grid gap-3 sm:grid-cols-4">
          <label className="text-sm font-medium text-slate-700 sm:col-span-2">
            Topic title
            <input className={`${inputClass} mt-1`} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} required />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Kind
            <select className={`${inputClass} mt-1`} value={kind} onChange={(e) => setKind(e.target.value as AutoBlogKind)}>
              {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            Notes
            <input
              className={`${inputClass} mt-1`}
              value={notes}
              maxLength={500}
              required={mathsHint}
              placeholder={mathsHint ? 'chapter, exercise, question range' : 'Optional'}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <div className="sm:col-span-4 flex flex-wrap items-center gap-3">
            <button type="submit" className={primaryBtn} disabled={busy || !title.trim()}>Add topic</button>
            {mathsHint && <span className="text-xs text-slate-500">Maths posts need notes: chapter, exercise, question range (up to 4 questions per post).</span>}
          </div>
        </form>
        {topics.length === 0 ? (
          <p className="text-sm text-slate-500">No queued topics.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {topics.map((topic) => (
              <li key={topic.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-slate-900">{topic.title}</div>
                  <div className="text-xs text-slate-500">
                    {kindLabel(topic.kind)}{topic.source === 'ai' ? ' (AI suggested)' : ''}{topic.notes ? ` - ${topic.notes}` : ''}
                  </div>
                </div>
                <button type="button" className={btnClass} aria-label={`Delete topic ${topic.title}`} onClick={() => removeTopic(topic.id)}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 text-base font-bold text-slate-900">Recent runs</h3>
        {runs.length === 0 ? (
          <p className="text-sm text-slate-500">No runs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Started</th>
                  <th className="py-2 pr-3">Trigger</th>
                  <th className="py-2 pr-3">Topic</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => (
                  <tr key={run.id} className="align-top">
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{formatTime(run.startedAt)}</td>
                    <td className="py-2 pr-3 text-slate-600">{run.trigger === 'manual' ? 'Manual' : 'Scheduled'}</td>
                    <td className="py-2 pr-3 text-slate-900">{run.topicTitle || '-'}</td>
                    <td className="py-2 pr-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${RUN_STYLE[run.status] || 'bg-slate-100 text-slate-700'}`}>{run.status}</span>
                    </td>
                    <td className="py-2 text-slate-600">
                      {run.errorMessage && <div className="text-rose-700">{run.errorMessage}</div>}
                      {run.postId && (
                        <div>
                          <div className="font-medium text-slate-900">{run.postTitle}</div>
                          {run.postSlug && <div className="text-xs text-slate-500">/{run.postSlug}</div>}
                          <div className="text-xs font-semibold text-amber-700">AI draft: needs review</div>
                          {isNewsRun(run.kind) && <div className="text-xs font-semibold text-amber-700">News draft: check sources, delete the note</div>}
                        </div>
                      )}
                      {(run.sources ?? []).length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-xs">
                          {(run.sources ?? []).map((source) => (
                            <li key={source.url}>
                              {source.url.startsWith('https://') ? (
                                <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-purple-700 underline">
                                  {source.title}
                                </a>
                              ) : (
                                <span>{source.title}</span>
                              )}
                              {source.outlet ? <span className="text-slate-500"> ({source.outlet})</span> : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminAutoBlog;
