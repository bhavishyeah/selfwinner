import React from 'react';
import { Link } from 'react-router-dom';

const NotFound: React.FC = () => (
  <div className="min-h-[60vh] flex flex-col items-center justify-center px-4 py-24 text-center">
    <p className="text-sm font-bold uppercase tracking-wider text-primary mb-3">Error 404</p>
    <h1 className="text-4xl font-extrabold text-slate-900 mb-3">Page not found</h1>
    <p className="text-slate-500 mb-8 max-w-md">The page you are looking for does not exist or was moved.</p>
    <Link to="/" className="rounded-xl bg-primary px-6 py-3 text-sm font-bold text-white hover:opacity-90">
      Back to home
    </Link>
  </div>
);

export default NotFound;