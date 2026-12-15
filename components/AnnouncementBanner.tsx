import React, { useEffect, useState } from 'react';
import { getPublicSettings, PublicSettings } from '../services/settingsService';

const COLORS: Record<string, string> = {
  info: 'bg-blue-600 text-white',
  warning: 'bg-amber-500 text-white',
  success: 'bg-emerald-600 text-white',
  error: 'bg-rose-600 text-white'
};

// Shows the admin announcement banner when it is enabled and not expired.
const AnnouncementBanner: React.FC = () => {
  const [settings, setSettings] = useState<PublicSettings>({});

  useEffect(() => {
    let active = true;
    getPublicSettings().then((s) => {
      if (active) setSettings(s);
    });
    return () => {
      active = false;
    };
  }, []);

  const { announcementBanner, bannerEnabled, announcementType, announcementExpiry } = settings;
  if (!bannerEnabled || !announcementBanner) return null;
  if (announcementExpiry && new Date(announcementExpiry).getTime() < Date.now()) return null;

  return (
    <div role="status" className={`px-4 py-2 text-center text-sm font-medium ${COLORS[announcementType || 'info'] || COLORS.info}`}>
      {announcementBanner}
    </div>
  );
};

export default AnnouncementBanner;