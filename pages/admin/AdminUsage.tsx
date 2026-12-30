import React, { useCallback, useEffect, useState } from 'react';
import { getAdminUsage, getAdminUsageForNote, exportAdminUsageCsv } from '../../services/adminService';

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
// Usage rows are deleted after this many days, so the server refuses wider ranges.
const RETENTION_DAYS = 180;
const formatTime = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
};
const formatBytes = (bytes: number) => {
  const b = bytes || 0;
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
};
const COLUMNS: { key: string; label: string }[] = [
  { key: 'title', label: 'Note' },
  { key: 'readers', label: 'Readers' },
  { key: 'seconds', label: 'Total time' },
  { key: 'avgSeconds', label: 'Avg time' },
  { key: 'bytes', label: 'Bytes served' },
  { key: 'lastViewed', label: 'Last viewed' }
];

const AdminUsage: React.FC = () => {
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getTime() - 29 * 86400000)));
  const [to, setTo] = useState(isoDay(today));
  const [sort, setSort] = useState('seconds');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [drill, setDrill] = useState<{ note: any; users: any[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setError('');
      setData(await getAdminUsage({ from, to, sort, dir }));
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load usage');
    }
  }, [from, to, sort, dir]);
  useEffect(() => {
    load();
  }, [load]);

  const sortBy = (key: string) => {
    if (key === sort) setDir(dir === 'asc' ? 'desc' : 'asc');
    else {
      setSort(key);
      setDir(key === 'title' ? 'asc' : 'desc');
    }
  };
  const openDrill = async (note: any) => {
    try {
      setDrill({ note, users: await getAdminUsageForNote(note.id, { from, to }) });
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load users');
    }
  };
  const download = async () => {
    try {
      const blob = await exportAdminUsageCsv({ from, to });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'usage.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Export failed');
    }
  };

  const toMs = Date.parse(`${to}T00:00:00Z`);
  const minFrom = Number.isNaN(toMs) ? undefined : isoDay(new Date(toMs - RETENTION_DAYS * 86400000));
  const totals = data?.totals;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-auto">
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <h3 className="text-lg font-semibold">Usage</h3>
        <label className="text-xs text-slate-500">From <input type="date" aria-label="From" min={minFrom} className="rounded border border-slate-200 px-2 py-1 text-sm" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-xs text-slate-500">To <input type="date" aria-label="To" className="rounded border border-slate-200 px-2 py-1 text-sm" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button onClick={download} className="rounded bg-emerald-600 px-3 py-1 text-sm text-white">Export CSV</button>
      </div>
      <p className="mb-3 text-xs text-slate-500">Usage data is kept for {RETENTION_DAYS} days.</p>
      {error && <p className="mb-3 text-sm text-rose-600">{error}</p>}
      {totals && (
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 p-3"><div className="text-xs text-slate-500">Unique readers</div><div className="text-xl font-semibold">{totals.uniqueReaders}</div></div>
          <div className="rounded-lg border border-slate-200 p-3"><div className="text-xs text-slate-500">Screen time</div><div className="text-xl font-semibold">{formatTime(totals.seconds)}</div></div>
          <div className="rounded-lg border border-slate-200 p-3"><div className="text-xs text-slate-500">Bytes served</div><div className="text-xl font-semibold">{formatBytes(totals.bytes)}</div></div>
        </div>
      )}
      <table className="w-full min-w-[800px] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {COLUMNS.map((c) => (
              <th key={c.key} className="py-2">
                <button onClick={() => sortBy(c.key)} className="font-medium">{c.label}{sort === c.key ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(data?.notes || []).map((n: any) => (
            <tr key={n.id} className="border-b border-slate-100">
              <td className="py-2"><button className="text-left text-primary hover:underline" onClick={() => openDrill(n)}>{n.title}</button></td>
              <td>{n.uniqueReaders}</td>
              <td>{formatTime(n.seconds)}</td>
              <td>{formatTime(n.avgSeconds)}</td>
              <td>{formatBytes(n.bytes)}</td>
              <td>{n.lastViewed ? new Date(n.lastViewed).toLocaleString() : '-'}</td>
            </tr>
          ))}
          {data && data.notes.length === 0 && (
            <tr><td colSpan={6} className="py-4 text-center text-slate-500">No usage in this period.</td></tr>
          )}
        </tbody>
      </table>
      {drill && (
        <div className="mt-5 rounded-lg border border-slate-200 p-4">
          <div className="mb-2 flex items-center justify-between">
            <h4 className="font-semibold">Users of {drill.note.title}</h4>
            <button className="text-sm text-slate-500" onClick={() => setDrill(null)}>Close</button>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500"><th className="py-2">User</th><th>Email</th><th>Time</th><th>Bytes served</th><th>Last viewed</th></tr>
            </thead>
            <tbody>
              {drill.users.map((u) => (
                <tr key={u.userId} className="border-b border-slate-100">
                  <td className="py-2">{u.name}</td>
                  <td>{u.email}</td>
                  <td>{formatTime(u.seconds)}</td>
                  <td>{formatBytes(u.bytes)}</td>
                  <td>{u.lastViewed ? new Date(u.lastViewed).toLocaleString() : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default AdminUsage;
