import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import authService from '../services/authService';
import { uploadNote, uploadNoteDirect, deleteNote, DIRECT_UPLOAD_MIN_BYTES, MAX_NOTE_PDF_BYTES, type UploadProgress } from '../services/notesService';
import {
  getAdminStats,
  getAdminUsers,
  getAdminNotes,
  updateAdminNote,
  getAdminTransactions,
  getAdminSettings,
  updateAdminSettings,
  refundAdminTransaction,
  createAdminNotification,
  getAdminNotifications,
  getAdminAuditLogs,
  exportAdminAuditLogsCsv,
  getAdminUser,
  updateAdminUser,
  toggleAdminUserBan,
  deleteAdminUser,
  updateAdminNotification
} from '../services/adminService';

import AdminUsage from './admin/AdminUsage';
import AdminSectionSwitcher, { useIsPhoneLayout } from '../components/admin/AdminSectionSwitcher';
// Loaded on demand so the blog editor (TipTap) is not part of the main bundle.
const AdminBlog = React.lazy(() => import('./admin/AdminBlog'));
const AdminAutoBlog = React.lazy(() => import('./admin/AdminAutoBlog'));

const formatMb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

type SectionKey = 'upload' | 'dashboard' | 'users' | 'notes' | 'payments' | 'settings' | 'notifications' | 'audit' | 'blog' | 'autoblog' | 'usage';

const sections: { key: SectionKey; label: string; icon: string }[] = [
  { key: 'upload', label: 'Upload Note', icon: 'fa-upload' },
  { key: 'dashboard', label: 'Dashboard', icon: 'fa-chart-line' },
  { key: 'users', label: 'Users', icon: 'fa-users' },
  { key: 'notes', label: 'Notes', icon: 'fa-file-alt' },
  { key: 'payments', label: 'Payments', icon: 'fa-credit-card' },
  { key: 'settings', label: 'Settings', icon: 'fa-cog' },
  { key: 'notifications', label: 'Notifications', icon: 'fa-bell' },
  { key: 'audit', label: 'Audit Log', icon: 'fa-history' },
  { key: 'usage', label: 'Usage', icon: 'fa-stopwatch' },
  { key: 'blog', label: 'Blog', icon: 'fa-pen-nib' },
  { key: 'autoblog', label: 'Auto-blog', icon: 'fa-robot' }
];

// ?section=<key> deep link. Unknown or missing values open Upload.
const readSectionFromUrl = (): SectionKey => {
  if (typeof window === 'undefined') return 'upload';
  const value = new URLSearchParams(window.location.search).get('section');
  return sections.find((s) => s.key === value)?.key || 'upload';
};

const Admin: React.FC<{ onLogout?: () => void }> = ({ onLogout }) => {
  const [activeSection, setActiveSection] = useState<SectionKey>(readSectionFromUrl);
  const isPhoneLayout = useIsPhoneLayout();
  const sectionChanged = useRef(false);

  useEffect(() => {
    if (!sectionChanged.current) {
      sectionChanged.current = true;
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set('section', activeSection);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, [activeSection]);

    const [stats, setStats] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [roleFilter, setRoleFilter] = useState('');
  const [notes, setNotes] = useState<any[]>([]);
  const [noteStatus, setNoteStatus] = useState('');
  const [transactions, setTransactions] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>({});
  const [editingNote, setEditingNote] = useState<any>(null);
  const [selectedTx, setSelectedTx] = useState<any>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notificationForm, setNotificationForm] = useState({ subject: '', message: '', audience: 'all', channel: 'in_app', scheduleAt: '' });
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditFilter, setAuditFilter] = useState({ actionType: '', adminEmail: '', dateFrom: '', dateTo: '' });
  const [refundForm, setRefundForm] = useState({ reason: '', refundType: 'full', refundAmount: '' });
  const [notesPage, setNotesPage] = useState(1);
  const [txPage, setTxPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);
  const [uploadForm, setUploadForm] = useState({ title: '', description: '', college: '', course: '', semester: '', subject: '', price: '', file: null as File | null });
  const [uploadMessage, setUploadMessage] = useState('');
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);

  const isAdmin = authService.isAdmin();
  const currentUserId = authService.getStoredUser()?.id;

  const [sectionErrors, setSectionErrors] = useState<Record<string, string>>({});
  const [userDetail, setUserDetail] = useState<any>(null);

  const errorText = (reason: any) => reason?.response?.data?.message || reason?.message || 'Could not load this section';

  // Every section loads on its own: one failing endpoint only marks its own section.
  useEffect(() => {
    const jobs: { key: SectionKey; run: () => Promise<any>; apply: (value: any) => void }[] = [
      { key: 'dashboard', run: getAdminStats, apply: setStats },
      { key: 'users', run: () => getAdminUsers(), apply: setUsers },
      { key: 'notes', run: () => getAdminNotes(), apply: (v) => setNotes(v?.notes || []) },
      { key: 'payments', run: () => getAdminTransactions(), apply: setTransactions },
      { key: 'settings', run: getAdminSettings, apply: setSettings },
      { key: 'notifications', run: getAdminNotifications, apply: setNotifications },
      { key: 'audit', run: () => getAdminAuditLogs({}), apply: setAuditLogs }
    ];
    const load = async () => {
      const results = await Promise.allSettled(jobs.map((job) => job.run()));
      const errors: Record<string, string> = {};
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') jobs[i].apply(result.value);
        else errors[jobs[i].key] = errorText(result.reason);
      });
      setSectionErrors(errors);
      setLoading(false);
    };
    load();
  }, []);

  const refreshUsers = async () => {
    try {
      setUsers(await getAdminUsers());
    } catch (err: any) {
      setSectionErrors((prev) => ({ ...prev, users: errorText(err) }));
    }
  };

  const runUserAction = async (action: () => Promise<any>) => {
    try {
      await action();
      await refreshUsers();
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Action failed');
    }
  };

  // A note is visible to the public when its status is active (or approved, which counts as published).
  // Hidden maps to 'inactive'. Publishing always sets 'active'.
  const isPublished = (n: any) => n.status === 'active' || n.status === 'approved';

  const togglePublished = async (n: any) => {
    try {
      const updated = await updateAdminNote(n._id, { status: isPublished(n) ? 'inactive' : 'active' });
      setNotes((prev) => prev.map((x) => (x._id === n._id ? { ...x, ...updated } : x)));
    } catch (err: any) {
      alert(errorText(err));
    }
  };

  const removeNote = async (n: any) => {
    if (!window.confirm(`Delete "${n.title}"? This cannot be undone.`)) return;
    if (await deleteNote(n._id)) setNotes((prev) => prev.filter((x) => x._id !== n._id));
    else alert('Could not delete this note. If it is part of a bundle, remove it from the bundle first.');
  };

  const downloadAuditCsv = async () => {
    try {
      const blob = await exportAdminAuditLogsCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'admin-audit-logs.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setSectionErrors((prev) => ({ ...prev, audit: 'Export failed' }));
    }
  };

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      const matchesSearch = !search || u.email?.toLowerCase().includes(search.toLowerCase());
      const matchesRole = !roleFilter || u.role === roleFilter;
      return matchesSearch && matchesRole;
    });
  }, [users, search, roleFilter]);

  if (!isAdmin) {
    return <div className="min-h-screen flex items-center justify-center text-red-600 font-semibold">Access denied.</div>;
  }

  return (
    <div className="min-h-app lg:h-screen bg-slate-100 max-w-full overflow-x-clip">
      <div className="grid h-full grid-cols-1 lg:grid-cols-[280px_1fr]">
        <aside className="hidden lg:flex flex-col border-r border-slate-200 bg-white p-4">
          <h1 className="text-xl font-bold text-slate-900 mb-4"><i className="fas fa-crown text-purple-600 mr-2" />SelfWinner Admin</h1>
          <nav className="space-y-1">
            {sections.map((section) => (
              <button
                key={section.key}
                onClick={() => setActiveSection(section.key)}
                className={`w-full rounded-lg px-3 py-2 text-left text-sm font-medium transition ${activeSection === section.key ? 'bg-purple-100 text-purple-700' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                <i className={`fas ${section.icon} mr-2`} />{section.label}
              </button>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 lg:h-full lg:overflow-y-auto">
          <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur px-4 py-3 sm:px-6">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-slate-400">Admin Panel</p>
                <h2 className="truncate text-lg font-bold text-slate-900">{sections.find((s) => s.key === activeSection)?.label}</h2>
              </div>
              <button onClick={() => (onLogout ? onLogout() : authService.logout())} className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Logout</button>
            </div>
          </header>

          {isPhoneLayout && (
            <AdminSectionSwitcher
              sections={sections}
              active={activeSection}
              onSelect={(key) => {
                setActiveSection(key as SectionKey);
                window.scrollTo(0, 0);
              }}
            />
          )}

          <section className="p-4 sm:p-6">
            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-500">Loading admin data...</div>
            ) : (
              <>
                {sectionErrors[activeSection] && (
                  <div role="alert" className="mb-4 rounded-lg bg-rose-100 px-4 py-3 text-sm text-rose-700">Could not load this section: {sectionErrors[activeSection]}</div>
                )}
                {activeSection === 'blog' && (<Suspense fallback={<div className="text-sm text-slate-500">Loading blog...</div>}><AdminBlog /></Suspense>)}
                {activeSection === 'autoblog' && (<Suspense fallback={<div className="text-sm text-slate-500">Loading auto-blog...</div>}><AdminAutoBlog /></Suspense>)}
                {activeSection === 'usage' && <AdminUsage />}
                {activeSection === 'upload' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 max-w-3xl">
                    <h3 className="text-lg font-semibold mb-4">Upload New Note</h3>
                    {uploadMessage && <div role={uploadMessage.includes('✅') ? 'status' : 'alert'} className={`mb-3 rounded-lg px-3 py-2 text-sm ${uploadMessage.includes('✅') ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>{uploadMessage}</div>}
                    {uploadLoading && uploadProgress && (
                      <div className="mb-3" data-testid="upload-progress">
                        <div className="h-2 w-full overflow-hidden rounded bg-slate-100">
                          <div className="h-2 bg-purple-600 transition-all" style={{ width: `${uploadProgress.total ? Math.min(100, Math.round((uploadProgress.loaded / uploadProgress.total) * 100)) : 0}%` }} />
                        </div>
                        <p className="mt-1 text-xs text-slate-600">
                          {uploadProgress.sent
                            ? 'File sent. Waiting for the server to save the note...'
                            : `Sending ${formatMb(uploadProgress.loaded)} of ${formatMb(uploadProgress.total)} MB (${uploadProgress.total ? Math.round((uploadProgress.loaded / uploadProgress.total) * 100) : 0}%)`}
                        </p>
                      </div>
                    )}
                    <form className="space-y-3" onSubmit={async (e) => {
                      e.preventDefault();
                      if (uploadForm.file && uploadForm.file.size > MAX_NOTE_PDF_BYTES) {
                        setUploadMessage('❌ File too large. Maximum size is 50MB');
                        return;
                      }
                      const abort = new AbortController();
                      uploadAbort.current = abort;
                      setUploadLoading(true);
                      setUploadMessage('');
                      setUploadProgress(null);
                      try {
                        const fields: Record<string, string> = {
                          title: uploadForm.title,
                          description: uploadForm.description,
                          college: uploadForm.college,
                          course: uploadForm.course,
                          semester: uploadForm.semester,
                          subject: uploadForm.subject,
                          price: uploadForm.price
                        };
                        const options = { onProgress: setUploadProgress, signal: abort.signal };
                        if (uploadForm.file && uploadForm.file.size > DIRECT_UPLOAD_MIN_BYTES) {
                          // Large file: straight to storage, then the server checks it and creates the note.
                          await uploadNoteDirect(fields, uploadForm.file, options);
                        } else {
                          const fd = new FormData();
                          for (const [k, v] of Object.entries(fields)) fd.append(k, v);
                          if (uploadForm.file) fd.append('pdf', uploadForm.file);
                          await uploadNote(fd, options);
                        }
                        setUploadMessage('✅ Note uploaded successfully');
                        setUploadForm({ title: '', description: '', college: '', course: '', semester: '', subject: '', price: '', file: null });
                      } catch (err: any) {
                        setUploadMessage('❌ ' + (err?.userMessage || err?.response?.data?.message || 'Upload failed'));
                      } finally {
                        uploadAbort.current = null;
                        setUploadLoading(false);
                        setUploadProgress(null);
                      }
                    }}>
                      <input className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Title" value={uploadForm.title} onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })} required />
                      <textarea className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Description" value={uploadForm.description} onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })} required />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="College" value={uploadForm.college} onChange={(e) => setUploadForm({ ...uploadForm, college: e.target.value })} required />
                        <input className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Course" value={uploadForm.course} onChange={(e) => setUploadForm({ ...uploadForm, course: e.target.value })} required />
                        <input className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Semester" value={uploadForm.semester} onChange={(e) => setUploadForm({ ...uploadForm, semester: e.target.value })} required />
                        <input className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Subject" value={uploadForm.subject} onChange={(e) => setUploadForm({ ...uploadForm, subject: e.target.value })} required />
                        <input type="number" className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Price" value={uploadForm.price} onChange={(e) => setUploadForm({ ...uploadForm, price: e.target.value })} required />
                        <input type="file" accept="application/pdf" className="w-full min-w-0 rounded-lg border border-slate-200 px-3 py-2 text-sm" onChange={(e) => setUploadForm({ ...uploadForm, file: e.target.files?.[0] || null })} required />
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button disabled={uploadLoading} className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{uploadLoading ? 'Uploading...' : 'Upload Note'}</button>
                        {uploadLoading && (
                          <button type="button" onClick={() => uploadAbort.current?.abort()} className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700">Cancel upload</button>
                        )}
                      </div>
                    </form>
                  </div>
                )}

                {/* ── DASHBOARD ── */}
                {activeSection === 'dashboard' && (
                  <div className="space-y-6">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
                      {[
                        { label: 'Total Users', value: stats?.users?.total || 0, icon: 'fa-users' },
                        { label: 'Total Notes', value: stats?.notes?.total || 0, icon: 'fa-file-alt' },
                        { label: 'Revenue', value: `₹${stats?.purchases?.revenue || 0}`, icon: 'fa-rupee-sign' },
                        { label: 'Active Listings', value: (stats?.notes?.active || 0) + (stats?.bundles?.active || 0), icon: 'fa-check-circle' },
                        { label: 'Purchases', value: stats?.purchases?.total || 0, icon: 'fa-shopping-cart' }
                      ].map((card) => (
                        <div key={card.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                          <div className="text-slate-400 text-sm"><i className={`fas ${card.icon} mr-2`} />{card.label}</div>
                          <div className="mt-2 text-2xl font-bold text-slate-900">{card.value}</div>
                        </div>
                      ))}
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <h3 className="font-semibold text-slate-900 mb-3">Recent Activity</h3>
                      <div className="space-y-2 text-sm text-slate-600">
                        {(stats?.recent?.users || []).slice(0, 5).map((u: any) => (
                          <div key={u._id} className="rounded-lg bg-slate-50 px-3 py-2">New signup: {u.email}</div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* ── USERS ── */}
                {activeSection === 'users' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5">
                    <div className="mb-4 flex flex-col gap-3 sm:flex-row">
                      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by email" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                      <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm sm:w-auto">
                        <option value="">All roles</option>
                        <option value="student">Student</option>
                        <option value="admin">Admin</option>
                      </select>
                    </div>
                    <div className="overflow-auto">
                      <table className="w-full min-w-[760px] text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-slate-500">
                            <th className="py-2">Email</th><th className="py-2">Role</th><th className="py-2">Status</th><th className="py-2">Joined</th><th className="py-2">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredUsers.map((u) => (
                            <tr key={u._id} className="border-b border-slate-100">
                              <td className="py-2">{u.email}</td>
                              <td className="py-2 capitalize">{u.role}</td>
                              <td className="py-2">{u.isActive ? 'Active' : 'Inactive'}</td>
                              <td className="py-2">{new Date(u.createdAt).toLocaleDateString()}</td>
                              <td className="py-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button className="rounded bg-slate-100 px-2 py-1" onClick={async () => { try { setUserDetail(await getAdminUser(u._id)); } catch (err: any) { alert(err?.response?.data?.message || 'Could not load user'); } }}>Details</button>
                                  <select value={u.role} disabled={u._id === currentUserId} onChange={(e) => { if (window.confirm(`Change role of ${u.email} to ${e.target.value}?`)) runUserAction(() => updateAdminUser(u._id, { role: e.target.value })); }} className="rounded border border-slate-200 px-1 py-1 text-xs">
                                    <option value="student">Student</option>
                                    <option value="admin">Admin</option>
                                  </select>
                                  {u.role !== 'admin' && (
                                    <button className="rounded bg-amber-100 px-2 py-1 text-amber-700" onClick={() => runUserAction(() => toggleAdminUserBan(u._id))}>{u.isActive ? 'Ban' : 'Unban'}</button>
                                  )}
                                  {u._id !== currentUserId && (
                                    <button className="rounded bg-rose-100 px-2 py-1 text-rose-700" onClick={() => { if (window.confirm(`Delete ${u.email}? This cannot be undone.`)) runUserAction(() => deleteAdminUser(u._id)); }}>Delete</button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* ── NOTES ── */}
                {activeSection === 'notes' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5">
                    <div className="mb-4 flex gap-3 flex-wrap">
                      <select value={noteStatus} onChange={(e) => setNoteStatus(e.target.value)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <option value="">All</option>
                        <option value="published">Published</option>
                        <option value="hidden">Hidden</option>
                        <option value="featured">Featured</option>
                      </select>
                      <button className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white" onClick={async () => { const r = await getAdminNotes({ status: noteStatus }); setNotes(r.notes || []); }}>Filter</button>
                    </div>
                    <div className="overflow-auto">
                      <table className="block w-full text-sm md:table md:min-w-[860px]">
                        <thead className="hidden md:table-header-group">
                          <tr className="border-b border-slate-200 text-left text-slate-500">
                            <th className="py-2">Title</th>
                            <th>Status</th>
                            <th>Price</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody className="block md:table-row-group">
                          {notes.slice((notesPage - 1) * 10, notesPage * 10).map((n) => (
                            <tr key={n._id} className="block border-b border-slate-100 py-2 md:table-row md:py-0">
                              <td className="block break-words py-1 font-medium md:table-cell md:py-2 md:font-normal">{n.title}</td>
                              <td className="block py-0.5 before:content-[attr(data-label)] md:table-cell md:py-0 md:before:content-none" data-label="Status: ">{isPublished(n) ? 'Published' : 'Hidden'}{n.featured ? ' (Featured)' : ''}</td>
                              <td className="block py-0.5 before:content-[attr(data-label)] md:table-cell md:py-0 md:before:content-none" data-label="Price: ">₹{n.price}</td>
                              <td className="block py-1 md:table-cell md:py-0">
                                <div className="flex flex-wrap gap-2">
                                  <button onClick={() => togglePublished(n)} className={`rounded px-2 py-1 ${isPublished(n) ? 'bg-slate-100 text-slate-700' : 'bg-emerald-100 text-emerald-700'}`}>{isPublished(n) ? 'Hide' : 'Publish'}</button>
                                  <button onClick={async () => { await updateAdminNote(n._id, { featured: !n.featured }); setNotes((prev) => prev.map((x) => x._id === n._id ? { ...x, featured: !x.featured } : x)); }} className="rounded bg-amber-100 px-2 py-1 text-amber-700">{n.featured ? 'Unfeature' : 'Feature'}</button>
                                  <button onClick={() => setEditingNote(n)} className="rounded bg-blue-100 px-2 py-1 text-blue-700">Edit</button>
                                  <button onClick={() => removeNote(n)} className="rounded bg-rose-100 px-2 py-1 text-rose-700">Delete</button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {/* ✅ Pagination now INSIDE the notes section div */}
                    <div className="mt-3 flex justify-end gap-2">
                      <button className="rounded border px-2 py-1 text-sm" disabled={notesPage === 1} onClick={() => setNotesPage((p) => Math.max(1, p - 1))}>Prev</button>
                      <span className="text-sm">Page {notesPage}</span>
                      <button className="rounded border px-2 py-1 text-sm" disabled={notesPage * 10 >= notes.length} onClick={() => setNotesPage((p) => p + 1)}>Next</button>
                    </div>
                  </div>
                )}

                {/* ── PAYMENTS ── */}
                {activeSection === 'payments' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">Transactions</p><p className="text-xl font-bold">{transactions.length}</p></div>
                      <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">Revenue</p><p className="text-xl font-bold">₹{transactions.filter((t) => t.status === 'completed').reduce((a, b) => a + Number(b.amount || 0), 0)}</p></div>
                      <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">Refunded</p><p className="text-xl font-bold">{transactions.filter((t) => t.status === 'refunded').length}</p></div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-auto">
                      <table className="w-full min-w-[900px] text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-slate-500">
                            <th className="py-2">Order</th><th>Buyer</th><th>Item</th><th>Amount</th><th>Status</th><th>Date</th><th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {transactions.slice((txPage - 1) * 10, txPage * 10).map((t) => (
                            <tr key={t._id} className="border-b border-slate-100">
                              <td className="py-2">{t._id.slice(-8)}</td>
                              <td>{t.userId?.email || '-'}</td>
                              <td>{t.itemId?.title || '-'}</td>
                              <td>₹{t.amount}</td>
                              <td>{t.status}</td>
                              <td>{new Date(t.createdAt).toLocaleDateString()}</td>
                              <td><button className="rounded bg-slate-100 px-2 py-1" onClick={() => setSelectedTx(t)}>View</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button className="rounded border px-2 py-1 text-sm" disabled={txPage === 1} onClick={() => setTxPage((p) => Math.max(1, p - 1))}>Prev</button>
                      <span className="text-sm">Page {txPage}</span>
                      <button className="rounded border px-2 py-1 text-sm" disabled={txPage * 10 >= transactions.length} onClick={() => setTxPage((p) => p + 1)}>Next</button>
                    </div>
                  </div>
                )}

                {/* ── SETTINGS ── */}
                {activeSection === 'settings' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 max-w-3xl">
                    <div>
                      <label className="text-sm text-slate-600">Platform Name</label>
                      <input value={settings.platformName || ''} onChange={(e) => setSettings({ ...settings, platformName: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!settings.allowRegistrations} onChange={(e) => setSettings({ ...settings, allowRegistrations: e.target.checked })} />Allow Registrations</label>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!settings.allowUploads} onChange={(e) => setSettings({ ...settings, allowUploads: e.target.checked })} />Allow Uploads</label>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!settings.allowPurchases} onChange={(e) => setSettings({ ...settings, allowPurchases: e.target.checked })} />Allow Purchases</label>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!settings.maintenanceMode} onChange={(e) => setSettings({ ...settings, maintenanceMode: e.target.checked })} />Maintenance Mode</label>
                    </div>
                    <div>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!settings.bannerEnabled} onChange={(e) => setSettings({ ...settings, bannerEnabled: e.target.checked })} />Show announcement banner</label>
                      <label className="text-sm text-slate-600">Announcement Banner</label>
                      <input value={settings.announcementBanner || ''} onChange={(e) => setSettings({ ...settings, announcementBanner: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select value={settings.announcementType || 'info'} onChange={(e) => setSettings({ ...settings, announcementType: e.target.value })} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <option value="info">Info</option>
                        <option value="warning">Warning</option>
                        <option value="success">Success</option>
                        <option value="error">Error</option>
                      </select>
                      <input type="datetime-local" value={settings.announcementExpiry || ''} onChange={(e) => setSettings({ ...settings, announcementExpiry: e.target.value })} className="rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <button onClick={async () => { const updated = await updateAdminSettings(settings); setSettings(updated); }} className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white">Save Settings</button>
                  </div>
                )}

                {/* ── NOTIFICATIONS ── */}
                {activeSection === 'notifications' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm"><span className="text-slate-500">Total Campaigns</span><div className="text-xl font-bold">{notifications.length}</div></div>
                      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm"><span className="text-slate-500">Scheduled</span><div className="text-xl font-bold">{notifications.filter((n) => n.status === 'scheduled').length}</div></div>
                      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm"><span className="text-slate-500">Sent</span><div className="text-xl font-bold">{notifications.filter((n) => n.status === 'sent').length}</div></div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-5 max-w-3xl space-y-3">
                      <h3 className="text-lg font-semibold">Broadcast Notification</h3>
                      <input className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Subject" value={notificationForm.subject} onChange={(e) => setNotificationForm({ ...notificationForm, subject: e.target.value })} />
                      <textarea className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Message" value={notificationForm.message} onChange={(e) => setNotificationForm({ ...notificationForm, message: e.target.value })} />
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <select className="rounded-lg border border-slate-200 px-3 py-2 text-sm" value={notificationForm.audience} onChange={(e) => setNotificationForm({ ...notificationForm, audience: e.target.value })}>
                          <option value="all">All Users</option>
                          <option value="sellers">Only Sellers</option>
                          <option value="buyers">Only Buyers</option>
                        </select>
                        <select className="rounded-lg border border-slate-200 px-3 py-2 text-sm" value={notificationForm.channel} onChange={(e) => setNotificationForm({ ...notificationForm, channel: e.target.value })}>
                          <option value="in_app">In-App</option>
                          <option value="email">Email</option>
                          <option value="both">Both</option>
                        </select>
                        <input type="datetime-local" className="rounded-lg border border-slate-200 px-3 py-2 text-sm" value={notificationForm.scheduleAt} onChange={(e) => setNotificationForm({ ...notificationForm, scheduleAt: e.target.value })} />
                      </div>
                      <button
                        className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white"
                        onClick={async () => {
                          const created = await createAdminNotification(notificationForm);
                          setNotifications((prev) => [created, ...prev]);
                          setNotificationForm({ subject: '', message: '', audience: 'all', channel: 'in_app', scheduleAt: '' });
                        }}
                      >
                        Send / Schedule
                      </button>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-auto">
                      <table className="w-full min-w-[860px] text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-slate-500">
                            <th className="py-2">Subject</th><th>Audience</th><th>Channel</th><th>Status</th><th>Created</th><th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {notifications.map((n) => (
                            <tr key={n._id} className="border-b border-slate-100">
                              <td className="py-2">{n.subject}</td>
                              <td>{n.audience}</td>
                              <td>{n.channel}</td>
                              <td>{n.status}</td>
                              <td>{new Date(n.createdAt).toLocaleString()}</td>
                              <td>
                                <div className="flex flex-wrap gap-2">
                                  {n.status === 'scheduled' && (
                                    <button className="rounded bg-amber-100 px-2 py-1 text-xs" onClick={async () => { const updated = await updateAdminNotification(n._id, { status: 'sent' }); setNotifications((prev) => prev.map((x) => x._id === updated._id ? updated : x)); }}>Mark Sent</button>
                                  )}
                                  <button className="rounded bg-slate-100 px-2 py-1 text-xs" onClick={async () => { const date = window.prompt('New schedule datetime (YYYY-MM-DDTHH:mm)') || ''; const updated = await updateAdminNotification(n._id, { scheduleAt: date, status: date ? 'scheduled' : n.status }); setNotifications((prev) => prev.map((x) => x._id === updated._id ? updated : x)); }}>Reschedule</button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* ── AUDIT ── */}
                {activeSection === 'audit' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-auto">
                    <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
                      <div><h3 className="text-lg font-semibold">Audit Log</h3></div>
                      <input className="rounded border border-slate-200 px-2 py-1 text-sm" placeholder="Action" value={auditFilter.actionType} onChange={(e) => setAuditFilter({ ...auditFilter, actionType: e.target.value })} />
                      <input className="rounded border border-slate-200 px-2 py-1 text-sm" placeholder="Admin email" value={auditFilter.adminEmail} onChange={(e) => setAuditFilter({ ...auditFilter, adminEmail: e.target.value })} />
                      <input type="date" className="rounded border border-slate-200 px-2 py-1 text-sm" value={auditFilter.dateFrom} onChange={(e) => setAuditFilter({ ...auditFilter, dateFrom: e.target.value })} />
                      <input type="date" className="rounded border border-slate-200 px-2 py-1 text-sm" value={auditFilter.dateTo} onChange={(e) => setAuditFilter({ ...auditFilter, dateTo: e.target.value })} />
                      <button className="rounded bg-slate-900 px-3 py-1 text-sm text-white" onClick={async () => setAuditLogs(await getAdminAuditLogs(auditFilter))}>Filter</button>
                      <button onClick={downloadAuditCsv} className="rounded bg-emerald-600 px-3 py-1 text-sm text-white">Export CSV</button>
                    </div>
                    <table className="w-full min-w-[900px] text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-left text-slate-500">
                          <th className="py-2">Timestamp</th><th>Admin</th><th>Action</th><th>Target</th><th>IP</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLogs.slice((auditPage - 1) * 10, auditPage * 10).map((log) => (
                          <tr key={log._id} className="border-b border-slate-100">
                            <td className="py-2">{new Date(log.createdAt).toLocaleString()}</td>
                            <td>{log.adminEmail || '-'}</td>
                            <td>{log.actionType}</td>
                            <td>{log.targetType}:{log.targetId}</td>
                            <td>{log.ipAddress || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="mt-3 flex justify-end gap-2">
                      <button className="rounded border px-2 py-1 text-sm" disabled={auditPage === 1} onClick={() => setAuditPage((p) => Math.max(1, p - 1))}>Prev</button>
                      <span className="text-sm">Page {auditPage}</span>
                      <button className="rounded border px-2 py-1 text-sm" disabled={auditPage * 10 >= auditLogs.length} onClick={() => setAuditPage((p) => p + 1)}>Next</button>
                    </div>
                  </div>
                )}

                {/* ── USER DETAIL MODAL ── */}
                {userDetail && (
                  <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
                    <div className="w-full max-w-xl rounded-xl bg-white p-5 max-h-[90vh] overflow-y-auto">
                      <h3 className="text-lg font-bold mb-3">User Details</h3>
                      <div className="space-y-1 text-sm text-slate-700">
                        <p><b>Email:</b> {userDetail.email}</p>
                        <p><b>Name:</b> {userDetail.name || '-'}</p>
                        <p><b>Role:</b> {userDetail.role}</p>
                        <p><b>Status:</b> {userDetail.isActive ? 'Active' : 'Banned'}</p>
                        <p><b>Joined:</b> {new Date(userDetail.createdAt).toLocaleString()}</p>
                        <p><b>College:</b> {userDetail.profile?.college || '-'}</p>
                        <p><b>Course:</b> {userDetail.profile?.course || '-'} (semester {userDetail.profile?.semester || '-'})</p>
                      </div>
                      <h4 className="mt-4 mb-2 font-semibold">Purchases ({(userDetail.purchases || []).length})</h4>
                      <ul className="space-y-1 text-sm text-slate-600">
                        {(userDetail.purchases || []).map((p: any) => (
                          <li key={p._id}>{p.itemId?.title || '(deleted item)'} - ₹{p.amount}</li>
                        ))}
                      </ul>
                      <div className="mt-4 flex justify-end">
                        <button className="rounded border px-3 py-2 text-sm" onClick={() => setUserDetail(null)}>Close</button>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── EDIT NOTE MODAL ── */}
                {editingNote && (
                  <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
                    <div className="w-full max-w-lg rounded-xl bg-white p-5">
                      <h3 className="mb-3 text-lg font-bold">Edit Note</h3>
                      <div className="space-y-3">
                        <input className="w-full rounded border border-slate-200 px-3 py-2 text-sm" value={editingNote.title || ''} onChange={(e) => setEditingNote({ ...editingNote, title: e.target.value })} placeholder="Title" />
                        <input className="w-full rounded border border-slate-200 px-3 py-2 text-sm" value={editingNote.subject || ''} onChange={(e) => setEditingNote({ ...editingNote, subject: e.target.value })} placeholder="Subject" />
                        <input className="w-full rounded border border-slate-200 px-3 py-2 text-sm" type="number" value={editingNote.price || 0} onChange={(e) => setEditingNote({ ...editingNote, price: Number(e.target.value) })} placeholder="Price" />
                      </div>
                      <div className="mt-4 flex flex-wrap justify-end gap-2">
                        <button className="rounded border px-3 py-2 text-sm" onClick={() => setEditingNote(null)}>Cancel</button>
                        <button className="rounded bg-purple-600 px-3 py-2 text-sm text-white" onClick={async () => { const updated = await updateAdminNote(editingNote._id, { title: editingNote.title, subject: editingNote.subject, price: editingNote.price }); setNotes((prev) => prev.map((n) => n._id === updated._id ? updated : n)); setEditingNote(null); }}>Save</button>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── TRANSACTION MODAL ── */}
                {selectedTx && (
                  <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
                    <div className="w-full max-w-xl rounded-xl bg-white p-5">
                      <h3 className="text-lg font-bold mb-3">Transaction Details</h3>
                      <div className="space-y-2 text-sm text-slate-700">
                        <p><b>Order:</b> {selectedTx._id}</p>
                        <p><b>Buyer:</b> {selectedTx.userId?.email || '-'}</p>
                        <p><b>Item:</b> {selectedTx.itemId?.title || '-'}</p>
                        <p><b>Amount:</b> ₹{selectedTx.amount}</p>
                        <p><b>Status:</b> {selectedTx.status}</p>
                      </div>
                      <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input className="rounded border border-slate-200 px-2 py-2 text-sm" placeholder="Refund reason" value={refundForm.reason} onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} />
                        <select className="rounded border border-slate-200 px-2 py-2 text-sm" value={refundForm.refundType} onChange={(e) => setRefundForm({ ...refundForm, refundType: e.target.value })}>
                          <option value="full">Full</option>
                          <option value="partial">Partial</option>
                        </select>
                        <input className="rounded border border-slate-200 px-2 py-2 text-sm" type="number" placeholder="Amount" disabled={refundForm.refundType !== 'partial'} value={refundForm.refundAmount} onChange={(e) => setRefundForm({ ...refundForm, refundAmount: e.target.value })} />
                      </div>
                      <div className="mt-4 flex flex-wrap justify-end gap-2">
                        <button className="rounded border px-3 py-2 text-sm" onClick={() => setSelectedTx(null)}>Close</button>
                        {selectedTx.status !== 'refunded' && (
                          <button className="rounded bg-rose-600 px-3 py-2 text-sm text-white" onClick={async () => { const updated = await refundAdminTransaction(selectedTx._id, { reason: refundForm.reason || 'Admin refund', refundType: refundForm.refundType as any, refundAmount: refundForm.refundType === 'partial' ? Number(refundForm.refundAmount || 0) : undefined }); setTransactions((prev) => prev.map((t) => t._id === updated._id ? updated : t)); setSelectedTx(updated); }}>Refund</button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

              </>
            )}
          </section>
        </main>
      </div>
    </div>
  );
};

export default Admin;
