import AnnouncementBanner from './AnnouncementBanner';
import { Outlet, useLocation } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import { showsFooter } from './footerRoutes';
import ConsentBanner from './ConsentBanner';

interface LayoutProps {
  user: any;
  onAuthChange: () => void;
  onLogout: () => void;
}

const Layout: React.FC<LayoutProps> = ({ user, onLogout }) => {
  const { pathname } = useLocation();

  return (
    <div className="min-h-app flex flex-col">
      <AnnouncementBanner />
      <Header user={user} onLogout={onLogout} />
      
      <main className="flex-1">
        <Outlet />
      </main>
      
      {showsFooter(pathname) && <Footer signedIn={!!user} />}
      <ConsentBanner />
    </div>
  );
};

export default Layout;