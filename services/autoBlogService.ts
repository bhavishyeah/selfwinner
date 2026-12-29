import api from './api';
export { errorMessage } from './blogService';

export type AutoBlogKind = 'explainer' | 'study_tip' | 'subject' | 'class10_maths';
export type AutoBlogNewsCategory = 'ai' | 'tech' | 'info' | 'business' | 'trends';
export type AutoBlogRunStatus = 'running' | 'succeeded' | 'failed';

export interface AutoBlogSettings {
  paused: boolean;
  dailyLimit: number;
  suggestTopics: boolean;
  newsKinds: AutoBlogNewsCategory[];
  newsDailyMax: number;
  updatedBy: string | null;
  updatedAt: string | null;
}
export interface AutoBlogStatus {
  settings: AutoBlogSettings;
  today: { day: string; count: number; limit: number; running: boolean; failed: number };
  queuedTopics: number;
  geminiConfigured: boolean;
  model: string;
  schedulerEnabled: boolean;
}
export interface AutoBlogTopic {
  id: string;
  title: string;
  kind: AutoBlogKind;
  notes: string;
  source: 'owner' | 'ai';
  status: 'queued' | 'used' | 'failed';
  attempts: number;
  postId: string | null;
  createdAt: string;
  usedAt: string | null;
}
export interface AutoBlogRunSource {
  title: string;
  url: string;
  outlet: string;
}
export interface AutoBlogRun {
  id: string;
  runDay: string;
  slotNo: number;
  trigger: 'schedule' | 'manual';
  status: AutoBlogRunStatus;
  topicId: string | null;
  topicTitle: string | null;
  kind: string | null;
  postId: string | null;
  postTitle: string | null;
  postSlug: string | null;
  postStatus: string | null;
  model: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  sources: AutoBlogRunSource[];
}
export interface AutoBlogSettingsInput {
  paused?: boolean;
  dailyLimit?: number;
  suggestTopics?: boolean;
  newsKinds?: AutoBlogNewsCategory[];
  newsDailyMax?: number;
}
export interface AutoBlogTopicInput {
  title: string;
  kind: AutoBlogKind;
  notes?: string;
}

const withNewsDefaults = (settings: AutoBlogSettings): AutoBlogSettings => ({
  ...settings,
  newsKinds: settings.newsKinds ?? [],
  newsDailyMax: settings.newsDailyMax ?? 1
});
export const getAutoBlogStatus = async (): Promise<AutoBlogStatus> => {
  const { data } = await api.get('/admin/auto-blog/status');
  return {
    settings: withNewsDefaults(data.settings),
    today: data.today,
    queuedTopics: data.queuedTopics ?? 0,
    geminiConfigured: !!data.geminiConfigured,
    model: data.model || '',
    schedulerEnabled: !!data.schedulerEnabled
  };
};
export const updateAutoBlogSettings = async (payload: AutoBlogSettingsInput): Promise<AutoBlogSettings> => {
  const { data } = await api.put('/admin/auto-blog/settings', payload);
  return withNewsDefaults(data.settings);
};
export const getAutoBlogTopics = async (status?: string): Promise<AutoBlogTopic[]> => {
  const { data } = await api.get('/admin/auto-blog/topics', { params: status ? { status } : {} });
  return data?.topics || [];
};
export const addAutoBlogTopic = async (payload: AutoBlogTopicInput): Promise<AutoBlogTopic> => {
  const { data } = await api.post('/admin/auto-blog/topics', payload);
  return data.topic;
};
export const deleteAutoBlogTopic = async (id: string): Promise<void> => {
  await api.delete(`/admin/auto-blog/topics/${id}`);
};
export const getAutoBlogRuns = async (limit = 30): Promise<AutoBlogRun[]> => {
  const { data } = await api.get('/admin/auto-blog/runs', { params: { limit } });
  return ((data?.runs || []) as AutoBlogRun[]).map((run) => ({ ...run, sources: run.sources ?? [] }));
};
export const generateAutoBlogNow = async (category?: AutoBlogNewsCategory): Promise<{ runId: string; message: string }> => {
  const { data } = await api.post('/admin/auto-blog/generate-now', category ? { category } : {});
  return { runId: data.runId, message: data.message || '' };
};
