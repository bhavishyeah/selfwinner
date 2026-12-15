import api from './api';

export interface PublicSettings {
  announcementBanner?: string;
  bannerEnabled?: boolean;
  announcementType?: 'info' | 'warning' | 'success' | 'error';
  announcementExpiry?: string;
}

// The announcement banner (no login needed). Any failure means no banner.
export const getPublicSettings = async (): Promise<PublicSettings> => {
  try {
    const { data } = await api.get('/settings/public');
    return data?.settings || {};
  } catch {
    return {};
  }
};