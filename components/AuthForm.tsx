import React, { useEffect, useRef, useState } from 'react';
import { API_ORIGIN } from '../services/api';
import { useNavigate } from 'react-router-dom';
import authService from '../services/authService';
import { resolvePostLoginTarget } from '../services/postLoginRedirect';
import axios from 'axios';
import CardSwap, { Card } from '../components/CardSwap/CardSwap';

interface AuthFormProps {
  onLoginSuccess?: () => void | Promise<void>;
}

const AuthForm: React.FC<AuthFormProps> = ({ onLoginSuccess }) => {
  // login: email + password. signup: name, email, password -> mails a code. otp: enter the 6-digit code (or resend).
  const [mode, setMode] = useState<'login' | 'signup' | 'otp'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [otp, setOtp] = useState('');
  const [cooldown, setCooldown] = useState(0);
  
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
  const googleInitialized = useRef(false);

  const navigate = useNavigate();

  

  // Counts the resend cooldown down once per second.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const switchMode = (next: 'login' | 'signup' | 'otp') => {
    setMode(next);
    setError('');
    setSuccess('');
    setOtp('');
  };

  const finishSignIn = async (user: { role?: string }, isNewUser: boolean) => {
    // Wait for the auth state to update, or a guarded destination would bounce back to /auth.
    if (onLoginSuccess) await onLoginSuccess();
    navigate(resolvePostLoginTarget(user, isNewUser), { replace: true });
  };

  const readError = (err: any, fallback: string) => {
    const data = err?.response?.data;
    if (err?.response?.status === 429 && typeof data?.retryAfter === 'number') setCooldown(data.retryAfter);
    return data?.message || fallback;
  };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const result = await authService.login({ email, password });
      if (result.success) await finishSignIn(result.user, false);
    } catch (err: any) {
      setError(readError(err, 'Login failed'));
    } finally {
      setLoading(false);
    }
  };

  const handleSignup = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const result = await authService.sendOtp({ name: name.trim() || undefined, email, password });
      if (result.success) {
        setMode('otp');
        setOtp('');
        setCooldown(60);
        setSuccess(result.message);
      }
    } catch (err: any) {
      setError(readError(err, 'Could not send the verification code'));
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const result = await authService.verifyOtp(email, otp.trim());
      if (result.success) await finishSignIn(result.user, true);
    } catch (err: any) {
      setError(readError(err, 'Verification failed'));
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const result = await authService.resendOtp(email);
      setCooldown(60);
      setSuccess(result.message);
    } catch (err: any) {
      setError(readError(err, 'Could not resend the code'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async (response: any) => {
    try {
const result = await axios.post(`${API_ORIGIN}/api/auth/google/callback`, {
          credential: response.credential
      });
      if (result.data.success) {
        localStorage.setItem('token', result.data.token);
        localStorage.setItem('user', JSON.stringify(result.data.user));
                setSuccess('Signed in successfully with Google!');
        if (onLoginSuccess) onLoginSuccess();
        const target = resolvePostLoginTarget(result.data.user, !!result.data.user.isNewUser);
        setTimeout(() => {
          if (result.data.user.role !== 'admin' && result.data.user.isNewUser) {
            navigate(target);
          } else {
            window.location.href = target;
          }
        }, 300);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Google login failed');
    }
  };

  useEffect(() => {
    if (!googleClientId) {
      return;
    }

    const intervalId = window.setInterval(() => {
      const googleObj = (window as any).google;
      if (!googleObj?.accounts?.id) {
        return;
      }

      if (!googleInitialized.current) {
        googleObj.accounts.id.initialize({
          client_id: googleClientId,
          callback: handleGoogleLogin
        });
                googleInitialized.current = true;
      }
     const btnContainer = document.getElementById('googleSignInButton');
      if (!btnContainer) {
        return;
      }
       btnContainer.innerHTML = '';
      googleObj.accounts.id.renderButton(btnContainer, {
        theme: 'outline',
        size: 'large',
        width: 380,
        text: 'signin_with'
            });

      window.clearInterval(intervalId);
    }, 100);
     return () => window.clearInterval(intervalId);
  }, [googleClientId]);

  return (
    <div className="min-h-screen flex bg-white overflow-hidden font-sans">
     
      <div className="w-full lg:w-1/2 flex items-center justify-center p-8 sm:p-12 lg:p-16 z-10 bg-white">
        <div className="max-w-md w-full space-y-6">
          <div>
            <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
              {mode === 'login' && 'Sign in to SelfWinner'}
              {mode === 'signup' && 'Create your account'}
              {mode === 'otp' && 'Verify your email'}
            </h2>
            <p className="mt-2 text-center text-sm text-gray-600">
              {mode === 'login' && 'Use your email and password, or continue with Google.'}
              {mode === 'signup' && 'We will email you a 6-digit code to confirm your address.'}
              {mode === 'otp' && `Enter the 6-digit code sent to ${email}.`}
            </p>
          </div>

          {mode === 'login' && (
            <form className="space-y-4" onSubmit={handleLogin}>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="Email"
                aria-label="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded border border-gray-300 px-3 py-2"
              />
              <input
                type="password"
                required
                autoComplete="current-password"
                placeholder="Password"
                aria-label="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded border border-gray-300 px-3 py-2"
              />
              <button type="submit" disabled={loading} className="w-full rounded bg-primary px-4 py-2 font-semibold text-white disabled:opacity-60">
                {loading ? 'Signing in...' : 'Sign in'}
              </button>
              <p className="text-center text-sm text-gray-600">
                New here?{' '}
                <button type="button" className="font-semibold text-primary" onClick={() => switchMode('signup')}>
                  Create an account
                </button>
              </p>
            </form>
          )}

          {mode === 'signup' && (
            <form className="space-y-4" onSubmit={handleSignup}>
              <input
                type="text"
                autoComplete="name"
                placeholder="Name"
                aria-label="Name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded border border-gray-300 px-3 py-2"
              />
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="Email"
                aria-label="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded border border-gray-300 px-3 py-2"
              />
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                placeholder="Password (8+ characters, a letter and a digit)"
                aria-label="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded border border-gray-300 px-3 py-2"
              />
              <button type="submit" disabled={loading} className="w-full rounded bg-primary px-4 py-2 font-semibold text-white disabled:opacity-60">
                {loading ? 'Sending code...' : 'Send verification code'}
              </button>
              <p className="text-center text-sm text-gray-600">
                Already have an account?{' '}
                <button type="button" className="font-semibold text-primary" onClick={() => switchMode('login')}>
                  Sign in
                </button>
              </p>
            </form>
          )}

          {mode === 'otp' && (
            <form className="space-y-4" onSubmit={handleVerify}>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoComplete="one-time-code"
                placeholder="6-digit code"
                aria-label="Verification code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                className="w-full rounded border border-gray-300 px-3 py-2 text-center tracking-widest"
              />
              <button type="submit" disabled={loading || otp.length !== 6} className="w-full rounded bg-primary px-4 py-2 font-semibold text-white disabled:opacity-60">
                {loading ? 'Verifying...' : 'Verify and create account'}
              </button>
              <div className="flex items-center justify-between text-sm">
                <button type="button" className="font-semibold text-primary disabled:text-gray-400" disabled={loading || cooldown > 0} onClick={handleResend}>
                  {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
                </button>
                <button type="button" className="text-gray-600" onClick={() => switchMode('signup')}>
                  Change email
                </button>
              </div>
            </form>
          )}

          <div className={mode === 'otp' ? 'hidden' : 'space-y-3'}>
            <p className="text-center text-xs uppercase tracking-wide text-gray-400">or</p>
            {googleClientId ? (
              <div className="w-full flex justify-center">
                <div id="googleSignInButton" className="w-full"></div>
              </div>
            ) : (
              <p className="text-xs text-center text-gray-500">
                Google sign-in is unavailable: missing <code>VITE_GOOGLE_CLIENT_ID</code>.
              </p>
            )}
          </div>

          {error && (
            <div role="alert" className="bg-red-50 border-l-4 border-red-500 p-4 rounded">
              <div className="flex">
                <div className="flex-shrink-0"><i className="fas fa-exclamation-circle text-red-500"></i></div>
                <div className="ml-3"><p className="text-sm text-red-700">{error}</p></div>
              </div>
            </div>
          )}

          {success && (
            <div role="status" className="bg-green-50 border-l-4 border-green-500 p-4 rounded">
              <div className="flex">
                <div className="flex-shrink-0"><i className="fas fa-check-circle text-green-500"></i></div>
                <div className="ml-3"><p className="text-sm text-green-700">{success}</p></div>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* --- RIGHT SIDE: DARK MODE 3D CARDS --- */}
      <div className="hidden lg:flex w-1/2 bg-[#050510] relative items-center justify-center overflow-hidden">
        
        {/* Glow Effects */}
        <div className="absolute top-[20%] right-[10%] w-[500px] h-[500px] bg-purple-600/20 rounded-full blur-[120px] pointer-events-none"></div>
        <div className="absolute bottom-[10%] left-[10%] w-[600px] h-[600px] bg-blue-600/20 rounded-full blur-[120px] pointer-events-none"></div>

        <div className="w-full h-full relative" style={{ minHeight: '600px' }}>
          <CardSwap
            cardDistance={60}
            verticalDistance={80}
            delay={4000}
            skewAmount={4}
            pauseOnHover
            width="100%"
            height="100%"
          >
            {/* --- CARD 1 --- */}
            <Card>
              <div className="card-header">
                <div className="window-btn bg-red-500/80"></div>
                <div className="window-btn bg-yellow-500/80"></div>
                <div className="window-btn bg-green-500/80"></div>
                <div className="text-[10px] text-white/30 ml-auto">Premium.tsx</div>
              </div>
              <div className="card-body text-center">
                {/* Blue/Indigo Gradient */}
                <h3 style={{ 
                    backgroundImage: 'linear-gradient(135deg, #fff 0%, #a5b4fc 100%)', 
                    fontSize: '2rem', 
                    lineHeight: '1.2' 
                }}>
                  LEARN SMARTER<br />NOT HARDER
                </h3>
                <p className="mt-2 text-sm text-white/60">Access premium notes instantly</p>
                <div className="absolute bottom-0 left-0 w-full h-1/2 bg-gradient-to-t from-blue-500/10 to-transparent pointer-events-none"></div>
              </div>
            </Card>

            {/* --- CARD 2 --- */}
            <Card>
              <div className="card-header">
                <div className="window-btn bg-slate-600"></div>
                <div className="window-btn bg-slate-600"></div>
                <div className="text-[10px] text-white/30 ml-auto">Secure.css</div>
              </div>
              <div className="card-body text-center">
                {/* Purple Gradient */}
                <h3 style={{ 
                    backgroundImage: 'linear-gradient(135deg, #fff 0%, #c084fc 100%)', 
                    fontSize: '2rem', 
                    lineHeight: '1.2' 
                }}>
                  SECURE<br />VIEWING
                </h3>
                <p className="mt-2 text-sm text-white/60">Protected content delivery</p>
                <div className="absolute bottom-0 left-0 w-full h-1/2 bg-gradient-to-t from-purple-500/10 to-transparent pointer-events-none"></div>
              </div>
            </Card>

            {/* --- CARD 3 --- */}
            <Card>
              <div className="card-header">
                <div className="window-btn bg-slate-600"></div>
                <div className="text-[10px] text-white/30 ml-auto">Connect.json</div>
              </div>
              <div className="card-body text-center">
                {/* Green Gradient */}
                <h3 style={{ 
                    backgroundImage: 'linear-gradient(135deg, #fff 0%, #4ade80 100%)', 
                    fontSize: '2rem', 
                    lineHeight: '1.2' 
                }}>
                  BUILT FOR<br />STUDENTS
                </h3>
                <p className="mt-2 text-sm text-white/60">Curated by top performers</p>
                <div className="absolute bottom-0 left-0 w-full h-1/2 bg-gradient-to-t from-green-500/10 to-transparent pointer-events-none"></div>
              </div>
            </Card>

          </CardSwap>
          
          {/* Aesthetic Text Overlay */}
          <div className="absolute bottom-12 left-12 z-0 pointer-events-none">
             <h2 className="text-white text-3xl font-bold tracking-tight mb-2">
                WHEN THE NOTES ARE <span className="text-transparent bg-clip-text bg-gradient-to-r from-sky-400 to-primary"> <br />TOO GOOD </span>, <br />YOU CAN'T IGNORE THEM.
             </h2>
             <p className="text-white/40 text-sm">Just look at it go!</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AuthForm;