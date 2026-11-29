import { useEffect, useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { auth } from '../config/firebase';

const isNative = Capacitor.isNativePlatform();

// Google blocks its sign-in popup inside the Android WebView, so the app asks
// the native Google account picker for an ID token and signs in with that.
async function signInWithGoogle() {
  if (!isNative) return signInWithPopup(auth, new GoogleAuthProvider());
  const result = await FirebaseAuthentication.signInWithGoogle();
  const idToken = result.credential?.idToken;
  if (!idToken) throw new Error('Google sign-in was cancelled.');
  return signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
}

async function signOutEverywhere() {
  await signOut(auth);
  // Also forget the native Google account, so the picker shows next time.
  if (isNative) await FirebaseAuthentication.signOut().catch(() => {});
}

export function AuthPanel({ user }: { user: User | null }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message.replace('Firebase: ', '') : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (user) {
    return (
      <div className="auth">
        <span className="auth-name" title={user.email ?? ''}>
          {user.displayName || user.email}
        </span>
        <button className="btn-ghost" onClick={() => signOutEverywhere()}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="auth">
      <button className="btn" onClick={() => setOpen((o) => !o)}>
        Sign in
      </button>
      {open && <div className="auth-backdrop" onClick={() => setOpen(false)} aria-hidden />}
      {open && (
        <div className="auth-pop" role="dialog" aria-label={mode === 'signin' ? 'Sign in' : 'Create account'}>
          <div className="auth-head">
            <strong>{mode === 'signin' ? 'Sign in' : 'Create account'}</strong>
            <button className="auth-close" onClick={() => setOpen(false)} aria-label="Close">
              ✕
            </button>
          </div>
          <p className="muted small auth-why">Save filters and favorite whales across devices.</p>
          <button className="btn wide" disabled={busy} onClick={() => run(signInWithGoogle)}>
            Continue with Google
          </button>
          <div className="or">or</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() =>
                mode === 'signin'
                  ? signInWithEmailAndPassword(auth, email, password)
                  : createUserWithEmailAndPassword(auth, email, password),
              );
            }}
          >
            <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            />
            <button className="btn wide" disabled={busy} type="submit">
              {mode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          </form>
          <button className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
            {mode === 'signin' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </div>
  );
}
