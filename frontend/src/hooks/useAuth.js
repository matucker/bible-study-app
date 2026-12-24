import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setRequestSession } from '../api/client.js';

/**
 * Central auth state for the whole app. Two checks happen on mount, in
 * order: whether this instance has ever been set up at all
 * (setupRequired), and — only if it has — whether the current browser
 * session already has someone logged in (api.me()). These are
 * deliberately separate from "is the app usable at all": an anonymous,
 * already-set-up, not-logged-in visitor is a perfectly normal, expected
 * state (public reading/search features stay fully available); only
 * setupRequired should force a completely different screen.
 */
export function useAuth() {
  const [user, setUser] = useState(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [verified, setVerified] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState(null);
  const denied = error?.denied;
  const pending = useRef(null);
  const channel = useRef(null);
  const session = useRef(0);

  const refresh = useCallback(async () => {
    pending.current?.abort();
    const check = new AbortController();
    pending.current = check;
    const timer = setTimeout(() => check.abort(), 5000);
    setChecking(true);
    try {
      const { setupRequired } = await api.bootstrapStatus(check.signal);
      if (pending.current !== check) return;
      if (typeof setupRequired !== 'boolean') throw new Error();
      const user = setupRequired ? null : (await api.me(check.signal)).user;
      if (user !== null && (typeof user?.id !== 'string' || !user.id)) throw new Error();
      if (pending.current !== check) return;
      setRequestSession(user);
      setSetupRequired(setupRequired);
      setUser(user);
      setVerified(true);
      setError(null);
    } catch (e) {
      if (pending.current !== check) return;
      setRequestSession(undefined);
      if (e.status === 401 || e.status === 403) {
        setVerified(false);
        setUser(null);
        setError({ denied: true, message: e.status === 403 ? 'Access denied' : 'Session could not be verified' });
      } else {
        const message = check.signal.aborted ? 'Connection timed out' : e.status ? 'Server unavailable' : 'Unable to connect';
        setError({ message });
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === check) {
        pending.current = null;
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    setRequestSession(undefined);
    refresh();
    function probe() {
      if (!pending.current) refresh();
    }
    try {
      channel.current = new BroadcastChannel('scriptkata-session');
      channel.current.onmessage = () => {
        session.current++;
        setRequestSession(undefined);
        setVerified(false);
        refresh();
      };
    } catch { /* Storage restrictions must not prevent online use. */ }
    function resume(event) {
      if (event.persisted) probe();
    }
    window.addEventListener('pageshow', resume);
    const events = ['online', 'offline', 'connection-lost', 'session-expired'];
    events.forEach(name => window.addEventListener(name, probe));
    return () => {
      events.forEach(name => window.removeEventListener(name, probe));
      window.removeEventListener('pageshow', resume);
      session.current++;
      channel.current?.close();
      pending.current?.abort();
      pending.current = null;
      setRequestSession(null);
    };
  }, [refresh]);

  async function changeSession(action) {
    const generation = ++session.current;
    const result = await action();
    if (generation !== session.current) return;
    pending.current?.abort();
    pending.current = null;
    channel.current?.postMessage('changed');
    if (denied) return refresh();
    setRequestSession(result?.user ?? null);
    setChecking(false);
    setError(null);
    setSetupRequired(false);
    setUser(result?.user ?? null);
    setVerified(true);
    return result?.user;
  }

  const bootstrap = credentials => changeSession(() => api.bootstrap(credentials));
  const login = credentials => changeSession(() => api.login(credentials));
  const logout = () => changeSession(() => api.logout());

  async function saveBibleReadingLayout(bibleReadingLayout) {
    const { user: updated } = await api.updateMyProfile({ bibleReadingLayout });
    setUser(current => current?.id === updated.id
      ? { ...current, bibleReadingLayout: updated.bibleReadingLayout }
      : current);
  }

  async function saveReadingTextSize(readingTextSize) {
    const { user: updated } = await api.updateMyProfile({ readingTextSize });
    setUser(current => current?.id === updated.id
      ? { ...current, readingTextSize: updated.readingTextSize }
      : current);
  }

  return {
    user, setupRequired, loading: !verified, checking, denied,
    error: error?.message,
    bootstrap, login, logout, refresh, saveBibleReadingLayout, saveReadingTextSize,
  };
}
