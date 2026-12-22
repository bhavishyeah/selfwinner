import api from './api';

export const getAdminStats = async () => {
  const { data } = await api.get('/admin/stats');
  return data?.stats;
};

export const getAdminUsers = async (params?: { search?: string; role?: string; isActive?: boolean }) => {
  const { data } = await api.get('/admin/users', { params });
  return data?.users || [];
};

export const getAdminNotes = async (params?: { search?: string; status?: string; page?: number; limit?: number }) => {
  const { data } = await api.get('/admin/notes', { params });
  return data;
};

export const updateAdminNote = async (id: string, payload: Record<string, any>) => {
  const { data } = await api.patch(`/admin/notes/${id}`, payload);
  return data?.note;
};

export const getAdminTransactions = async (params?: { search?: string; status?: string }) => {
  const { data } = await api.get('/admin/transactions', { params });
  return data?.transactions || [];
};

export const getAdminSettings = async () => {
  const { data } = await api.get('/admin/settings');
  return data?.settings || {};
};

export const updateAdminSettings = async (payload: Record<string, any>) => {
  const { data } = await api.patch('/admin/settings', payload);
  return data?.settings || {};
};

export const refundAdminTransaction = async (id: string, payload: { reason: string; refundAmount?: number; refundType?: 'full' | 'partial' }) => {
  const { data } = await api.post(`/admin/transactions/${id}/refund`, payload);
  return data?.transaction;
};  
export const createAdminNotification = async (payload: Record<string, any>) => {
  const { data } = await api.post('/admin/notifications', payload);
  return data?.notification;
};

export const getAdminNotifications = async () => {
  const { data } = await api.get('/admin/notifications');
  return data?.notifications || [];
};
export const getAdminAuditLogs = async (params?: { actionType?: string; adminEmail?: string; dateFrom?: string; dateTo?: string }) => {
      const { data } = await api.get('/admin/audit-logs', { params });
  return data?.logs || [];
};
// Authenticated download (the request interceptor adds the Authorization header); returns the CSV blob.
export const exportAdminAuditLogsCsv = async (): Promise<Blob> => {
  const { data } = await api.get('/admin/audit-logs/export', { responseType: 'blob' });
  return data;
};

export const getAdminUser = async (id: string) => {
  const { data } = await api.get(`/admin/users/${id}`);
  return data?.user;
};

export const updateAdminUser = async (id: string, payload: { role?: string; isActive?: boolean }) => {
  const { data } = await api.put(`/admin/users/${id}`, payload);
  return data?.user;
};

export const toggleAdminUserBan = async (id: string) => {
  const { data } = await api.put(`/admin/users/${id}/ban`);
  return data?.user;
};

export const deleteAdminUser = async (id: string) => {
  await api.delete(`/admin/users/${id}`);
};

export const updateAdminNotification = async (id: string, payload: Record<string, any>) => {
  const { data } = await api.patch(`/admin/notifications/${id}`, payload);
  return data?.notification;
};
export const getAdminUsage = async (params: { from?: string; to?: string; sort?: string; dir?: string }) => {
  const { data } = await api.get('/admin/usage', { params });
  return data;
};
export const getAdminUsageForNote = async (id: string, params: { from?: string; to?: string }) => {
  const { data } = await api.get(`/admin/usage/notes/${id}/users`, { params });
  return data?.users || [];
};
// Authenticated download; returns the CSV blob.
export const exportAdminUsageCsv = async (params: { from?: string; to?: string }): Promise<Blob> => {
  const { data } = await api.get('/admin/usage/export', { params, responseType: 'blob' });
  return data;
};
