import AnnouncementBanner from './AnnouncementBanner';
import { Outlet, useNavigate } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import ConsentBanner from './ConsentBanner';
import authService from '../services/authService';

interface LayoutProps {
  user: any;
  onAuthChange: () => void;
}

const Layout: React.FC<LayoutProps> = ({ user, onAuthChange }) => {
  const navigate = useNavigate();

  const handleLogout = () => {
    authService.logout();
    onAuthChange();
    navigate('/');
  };

  return (
    <div className="min-h-screen flex flex-col">
      <AnnouncementBanner />
      <Header user={user} onLogout={handleLogout} />
      
      <main className="flex-1">
        <Outlet />
      </main>
      
      <Footer />
      <ConsentBanner />
    </div>
  );
};

export default Layout;