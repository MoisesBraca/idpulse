import { useState, useCallback, useEffect, useRef } from 'react';
import api, { setAuthToken, clearAuth } from '../api/client';

const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // Renova a cada 6 horas
const MIN_VISIBILITY_GAP_MS = 10 * 60 * 1000;   // Evita chamadas repetidas ao alternar abas

export default function useAuth() {
  const [user, setUser] = useState(() => {
    try {
      const u = localStorage.getItem('controlid_user');
      return u ? JSON.parse(u) : null;
    } catch { return null; }
  });

  const [token, setToken] = useState(() => {
    const t = localStorage.getItem('controlid_token');
    if (t) setAuthToken(t);
    return t || null;
  });

  const lastRefreshRef = useRef(0);

  const handleLogin = (u, t) => {
    lastRefreshRef.current = Date.now();
    setUser(u);
    setToken(t);
    setAuthToken(t);
    localStorage.setItem('controlid_token', t);
    localStorage.setItem('controlid_user', JSON.stringify(u));
  };

  const handleLogout = useCallback(() => {
    const currentToken = localStorage.getItem('controlid_token');
    if (currentToken) {
      api.post('/logout', null, { headers: { Authorization: `Bearer ${currentToken}` } }).catch(() => {});
    }
    setUser(null);
    setToken(null);
    clearAuth();
  }, []);

  const updateToken = useCallback((newToken) => {
    if (!newToken) return;
    setToken(newToken);
    setAuthToken(newToken);
    localStorage.setItem('controlid_token', newToken);
  }, []);

  const updateUser = useCallback((u) => {
    setUser(u);
    localStorage.setItem('controlid_user', JSON.stringify(u));
  }, []);

  const isLoggedIn = Boolean(token);

  // Renovação silenciosa do JWT para manter estações de monitoramento 24/7 sempre logadas
  useEffect(() => {
    if (!isLoggedIn) return;
    let cancelled = false;

    const refreshSession = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastRefreshRef.current < MIN_VISIBILITY_GAP_MS) return;
      lastRefreshRef.current = now;
      try {
        const res = await api.post('/refresh');
        if (cancelled || !res.data?.token) return;
        updateToken(res.data.token);
        if (res.data.user) updateUser(res.data.user);
      } catch {
        // Erros 401 reais são tratados pelo interceptor global; quedas momentâneas aguardam o próximo ciclo
      }
    };

    refreshSession(true);
    const timer = setInterval(() => refreshSession(true), REFRESH_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshSession(false);
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isLoggedIn, updateToken, updateUser]);

  return { user, token, handleLogin, handleLogout, updateUser, updateToken };
}
