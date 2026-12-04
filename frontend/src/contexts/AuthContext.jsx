import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiFetch, setInMemoryCsrfToken } from '../config/api.js';

const AuthContext = createContext(null);

const POLL_INTERVAL_MS = 45_000;
const ACTIVITY_THROTTLE_MS = 60_000;

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [authSource, setAuthSource] = useState(null);
  const [sessionMeta, setSessionMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [idleWarningRemainingMs, setIdleWarningRemainingMs] = useState(null);
  const lastActivityPingRef = useRef(0);

  const clearSessionState = useCallback(() => {
    setUser(null);
    setAuthSource(null);
    setSessionMeta(null);
    setIdleWarningRemainingMs(null);
    setInMemoryCsrfToken(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    sessionStorage.removeItem('isAuthenticated');
    sessionStorage.removeItem('userRole');
  }, []);

  const applySessionPayload = useCallback((data) => {
    const nextUser = data?.user || (data?._id ? data : null);
    if (!nextUser) {
      clearSessionState();
      return;
    }
    setUser(nextUser);
    setAuthSource(data.authSource || data.session?.authSource || null);
    setSessionMeta(data.session || null);
    if (data.csrfToken) setInMemoryCsrfToken(data.csrfToken);
  }, [clearSessionState]);

  const refreshSession = useCallback(async () => {
    try {
      const response = await apiFetch('/auth/session', {
        method: 'GET',
        headers: { 'X-Background-Check': '1' },
      });
      if (!response.ok) {
        clearSessionState();
        return false;
      }
      const data = await response.json();
      applySessionPayload(data);
      return true;
    } catch {
      return false;
    } finally {
      setLoading(false);
    }
  }, [applySessionPayload, clearSessionState]);

  useEffect(() => {
    // Clean legacy localStorage tokens from older builds.
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    // Skip initial session check during SSO handshake to avoid expected 401 noise.
    if (/\/(sso-start|sso-callback)\/?$/.test(window.location.pathname)) {
      setLoading(false);
      return;
    }
    refreshSession();
  }, [refreshSession]);

  const login = useCallback((sessionPayload) => {
    applySessionPayload(sessionPayload);
    setLoading(false);
  }, [applySessionPayload]);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // Always clear local UI state even if network fails.
    } finally {
      clearSessionState();
    }
  }, [clearSessionState]);

  const reportActivity = useCallback(async (force = false) => {
    if (authSource !== 'mysuka') return;
    const now = Date.now();
    if (!force && now - lastActivityPingRef.current < ACTIVITY_THROTTLE_MS) return;
    lastActivityPingRef.current = now;

    try {
      const response = await apiFetch('/auth/activity', {
        method: 'POST',
        body: JSON.stringify({ trigger: 'user_interaction' }),
      });
      if (response.status === 401) {
        clearSessionState();
        return;
      }
      if (response.ok) {
        const data = await response.json();
        if (data.session) setSessionMeta(data.session);
        setIdleWarningRemainingMs(null);
      }
    } catch {
      // Transient network failures will be caught by next validation check.
    }
  }, [authSource, clearSessionState]);

  // Background polling validates central status without extending idle timer.
  useEffect(() => {
    if (!user) return undefined;
    const timer = window.setInterval(() => {
      refreshSession();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [user, refreshSession]);

  // Track meaningful human interactions (clicks, keydowns, submissions) only for My-SUKA sessions.
  useEffect(() => {
    if (authSource !== 'mysuka') return undefined;
    const handleInteraction = () => reportActivity(false);
    window.addEventListener('pointerdown', handleInteraction, { passive: true });
    window.addEventListener('keydown', handleInteraction, { passive: true });
    window.addEventListener('submit', handleInteraction, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleInteraction);
      window.removeEventListener('keydown', handleInteraction);
      window.removeEventListener('submit', handleInteraction);
    };
  }, [authSource, reportActivity]);

  // Idle warning countdown (2 minutes before 30-minute idle timeout).
  useEffect(() => {
    if (authSource !== 'mysuka' || !sessionMeta?.idleExpiresAt) {
      setIdleWarningRemainingMs(null);
      return undefined;
    }

    const warningWindow = sessionMeta.idleWarningMs || 2 * 60 * 1000;
    const updateCountdown = () => {
      const remaining = new Date(sessionMeta.idleExpiresAt).getTime() - Date.now();
      if (remaining <= 0) {
        setIdleWarningRemainingMs(0);
        refreshSession();
      } else if (remaining <= warningWindow) {
        setIdleWarningRemainingMs(remaining);
      } else {
        setIdleWarningRemainingMs(null);
      }
    };

    updateCountdown();
    const ticker = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(ticker);
  }, [authSource, sessionMeta, refreshSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token: user ? 'cookie-session' : null,
        authSource,
        sessionMeta,
        loading,
        idleWarningRemainingMs,
        login,
        logout,
        refreshSession,
        reportActivity,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  return useContext(AuthContext);
};
