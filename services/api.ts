import axios from 'axios';
import { rememberCurrentPage } from './postLoginRedirect';

// Backend API URL
// VITE_API_URL is the backend origin (for example https://api.example.com). A production build without it
// would call the wrong host, so fail loudly; development falls back to the local backend.
const configuredUrl = import.meta.env.VITE_API_URL as string | undefined;
// Browser only: the build-time prerender imports this module in Node and has no API calls to make.
if (!configuredUrl && import.meta.env.PROD && typeof window !== 'undefined') {
  throw new Error('VITE_API_URL is not set. Set it to the backend URL (for example https://api.example.com) before building.');
}
export const API_ORIGIN = (configuredUrl || 'http://localhost:5000').replace(/\/+$/, '');
const API_BASE_URL = `${API_ORIGIN}/api`;
const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 120000,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Add token to requests if it exists
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Login, signup (OTP) and Google sign-in report their own 401/400 errors to the form.
const AUTH_FORM_ROUTES = /^\/(auth\/login|auth\/google|auth\/logout|otp\/)/;

// True when a 401 means the stored session expired: the request carried a token and was not
// one of the sign-in routes, whose errors belong to the form.
export const shouldEndSession = (error: any): boolean => {
  if (error?.response?.status !== 401) return false;
  const config = error.config || {};
  const sentToken = Boolean(config.headers?.Authorization || config.headers?.get?.('Authorization'));
  if (!sentToken) return false;
  const url = String(config.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/^\/api(?=\/)/, '');
  return !AUTH_FORM_ROUTES.test(url);
};

// Handle response errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (shouldEndSession(error)) {
      // The session is no longer valid: clear it and go to the sign-in page.
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      rememberCurrentPage();
      window.location.href = '/auth';
    }
    return Promise.reject(error);
  }
);

export default api;
