import React from 'react';
import { Link } from 'react-router-dom';
import { openSettings } from '../consent/consentStore';

const Footer: React.FC<{ signedIn?: boolean }> = ({ signedIn }) => {
  // Current year, read when the page renders. The prerendered HTML carries the build year, and an
  // inline script in index.html corrects it before first paint (see data-current-year).
  const year = new Date().getFullYear();
  return (
    <footer className="bg-gray-900 text-gray-300 mt-20">
      <div className="max-w-7xl mx-auto px-4 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* About Section */}
          <div>
            <div className="flex items-center space-x-2 mb-4">
              <div className="w-10 h-10 bg-gradient-to-br from-primary to-blue-600 rounded-lg flex items-center justify-center">
                <span className="text-white font-bold text-xl">S</span>
              </div>
              <span className="font-bold text-xl text-white">SelfWinner</span>
            </div>
            <p className="text-sm text-gray-400">
              A platform for buying and selling quality-checked academic notes.
            </p>
          </div>

          {/* Quick Links */}
          <div>
            <h3 className="font-semibold text-white mb-4">Quick Links</h3>
            <ul className="space-y-2 text-sm">
              <li>
                <Link to={signedIn ? '/dashboard' : '/'} className="hover:text-white transition-colors">
                  {signedIn ? 'Dashboard' : 'Home'}
                </Link>
              </li>
              <li>
                <Link to="/notes" className="hover:text-white transition-colors">
                  Browse Notes
                </Link>
              </li>
              <li>
                <Link to="/how-it-works" className="hover:text-white transition-colors">
                  How It Works
                </Link>
              </li>
              <li>
                <Link to="/offers" className="hover:text-white transition-colors">
                  Offers
                </Link>
              </li>
              <li>
                <Link to="/blog" className="hover:text-white transition-colors">
                  Blog
                </Link>
              </li>
            </ul>
          </div>

          {/* Support */}
          <div>
            <h3 className="font-semibold text-white mb-4">Support</h3>
            <ul className="space-y-2 text-sm">
              <li>
                <Link to="/faq" className="hover:text-white transition-colors">
                  FAQ
                </Link>
              </li>
              <li>
                <Link to="/contact" className="hover:text-white transition-colors">
                  Contact Us
                </Link>
              </li>
              <li>
                <Link to="/legal#privacy" className="hover:text-white transition-colors">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <button type="button" onClick={openSettings} className="hover:text-white transition-colors">
                  Cookie settings
                </button>
              </li>
              <li>
                <Link to="/legal" className="hover:text-white transition-colors">
                  Legal & Trust
                </Link>
              </li>
              <li>
                <Link to="/about" className="hover:text-white transition-colors">
                  About Us
                </Link>
              </li>
            </ul>
          </div>

          {/* Contact Info */}
          <div>
            <h3 className="font-semibold text-white mb-4">Contact</h3>
            <ul className="space-y-3 text-sm">
              <li className="flex items-center space-x-2">
                <i className="fas fa-envelope text-primary"></i>
                <span className="min-w-0 break-all">solo.bhavishya@gmail.com</span>
              </li>
              <li className="flex items-center space-x-2">
                <i className="fas fa-map-marker-alt text-primary"></i>
                <span>India</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="border-t border-gray-800 mt-8 pt-8 text-center text-sm">
          <p>&copy; <span data-current-year>{year}</span> SelfWinner. All rights reserved.</p>
          <p className="mt-2 text-gray-500">
            Made with <i className="fas fa-heart text-red-500"></i> for students
          </p>
        </div>
      </div>
    </footer>
  );
};

export default Footer;