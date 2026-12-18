import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import React, { useEffect, useState } from 'react';
import authService from './services/authService';

// Import pages
import Layout from './components/Layout';
import Home from './pages/Home';
import HowItWorks from './pages/HowItWorks';
import Offers from './pages/Offers';
import FAQ from './pages/FAQ';
import Contact from './pages/Contact';
import Legal from './pages/Legal';
import About from './pages/About';
import AuthForm from './components/AuthForm'; // Or wherever your AuthForm is
import Dashboard from './pages/Dashboard';
import Admin from './pages/Admin';
import NoteView from './pages/NoteView';
import BundleView from './pages/BundleView';
import ProfileSetup from './pages/ProfileSetup';
import Notes from './pages/Notes';
import Bundles from './pages/Bundles';
import Blog from './pages/Blog';
import BlogPost from './pages/BlogPost';
import SecurePDFViewer from './pages/SecurePDFViewer';
import NotFound from './pages/NotFound';
import Seo from './components/Seo';

// Sets the title, description, canonical and robots tags for a route.
const seo = (pageKey: string, element: React.ReactElement) => (
  <>
    <Seo pageKey={pageKey} />
    {element}
  </>
);

// Wrapper component to conditionally show Layout
export function AppRoutes() {
  const location = useLocation();
  const [user, setUser] = useState<any>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);

  // Check if current route is the PDF viewer
  const isPDFViewerRoute = location.pathname.startsWith('/viewer/');

  useEffect(() => {
    checkAuth();
    
    window.addEventListener('storage', checkAuth);
    return () => window.removeEventListener('storage', checkAuth);
  }, []);

  const checkAuth = async () => {
    try {
      const token = authService.getToken();
      if (token) {
        const userData = await authService.getCurrentUser();
        if (userData) {
          setUser(userData);
          setIsAuthenticated(true);
          setIsAdmin(userData.role === 'admin');
        } else {
          setUser(null);
          setIsAuthenticated(false);
          setIsAdmin(false);
        }
      } else {
        setUser(null);
        setIsAuthenticated(false);
        setIsAdmin(false);
      }
    } catch (error) {
      console.error('Auth check error:', error);
      setUser(null);
      setIsAuthenticated(false);
      setIsAdmin(false);
    } finally {
      setLoading(false);
    }
  };

  // Public routes render at once so crawlers and the prerender see real content. Only the
  // routes that depend on the session wait for the auth check, behind this loader.
  const loader = (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-xl">Loading...</div>
    </div>
  );
  const guarded = (element: React.ReactElement) => (loading ? loader : element);

  // If PDF viewer route, render without Layout
  if (isPDFViewerRoute) {
    return (
      <Routes>
        <Route 
          path="/viewer/:id" 
          element={
            guarded(isAuthenticated ? <SecurePDFViewer /> : <Navigate to="/auth" replace />)
          } 
        />
      </Routes>
    );
  }

  return (
    <Routes>
      {/* 1. AUTH ROUTE (Moved OUTSIDE the Layout wrapper) 
        This ensures Navbar/Footer do NOT show on this page.
      */}
      <Route 
        path="/auth" 
        element={
          seo('auth', guarded(isAuthenticated ? <Navigate to="/dashboard" replace /> : <AuthForm onLoginSuccess={checkAuth} />))
        } 
      />

      {/* 2. MAIN ROUTES (Wrapped in Layout) 
        All these pages will have Navbar & Footer
      */}
      <Route path="/" element={<Layout user={user} onAuthChange={checkAuth} />}>
        <Route index element={seo('home', <Home user={user} />)} />
        <Route path="how-it-works" element={seo('howItWorks', <HowItWorks />)} />
        <Route path="offers" element={seo('offers', <Offers />)} />
        <Route path="faq" element={seo('faq', <FAQ />)} />
        <Route path="contact" element={seo('contact', <Contact />)} />
        <Route path="legal" element={seo('legal', <Legal />)} />
        <Route path="about" element={seo('about', <About />)} />
        <Route path="notes" element={seo('notes', <Notes />)} />
        <Route path="bundles" element={seo('bundles', <Bundles />)} />
        {/* Blog pages set their own title and robots tags from the post data. */}
        <Route path="blog" element={<Blog />} />
        <Route path="blog/tag/:tag" element={<Blog />} />
        <Route path="blog/:slug" element={<BlogPost />} />
        
        <Route 
          path="dashboard" 
          element={
            seo('dashboard', guarded(isAuthenticated && user ? <Dashboard user={user} setUser={setUser} /> : <Navigate to="/auth" replace />))
          } 
        />
        <Route 
          path="profile-setup" 
          element={
            seo('profileSetup', guarded(isAuthenticated && user ? <ProfileSetup user={user} setUser={setUser} /> : <Navigate to="/auth" replace />))
          } 
        />
        <Route 
          path="notes/:id" 
          element={
            seo('noteView', guarded(isAuthenticated ? <NoteView /> : <Navigate to="/auth" replace />))
          } 
        />
        <Route 
          path="bundles/:id" 
          element={
            seo('bundleView', guarded(isAuthenticated ? <BundleView /> : <Navigate to="/auth" replace />))
          } 
        />
        
        <Route 
          path="admin" 
          element={
            seo('admin', guarded(isAuthenticated && isAdmin && user ? <Admin /> : <Navigate to="/" replace />))
          } 
        />
        
        <Route path="*" element={seo('notFound', <NotFound />)} />
      </Route>
    </Routes>
  );
}

function App() {
  return (
    <Router>
      <AppRoutes />
    </Router>
  );
}

export default App;