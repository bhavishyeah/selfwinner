import AnnouncementBanner from './AnnouncementBanner';
import { Outlet } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import ConsentBanner from './ConsentBanner';

interface LayoutProps {
  user: any;
  onAuthChange: () => void;
  onLogout: () => void;
}

const Layout: React.FC<LayoutProps> = ({ user, onLogout }) => {

  return (
    <div className="min-h-screen flex flex-col">
      <AnnouncementBanner />
      <Header user={user} onLogout={onLogout} />
      
      <main className="flex-1">
        <Outlet />
      </main>
      
      <Footer signedIn={!!user} />
      <ConsentBanner />
    </div>
  );
};

export default Layout;