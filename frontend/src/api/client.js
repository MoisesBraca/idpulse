import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  // Evita spinners presos se o servidor não responder (relatórios PDF podem levar alguns segundos)
  timeout: 60000,
});

export function setAuthToken(token) {
  if (token) {
    api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
  } else {
    delete api.defaults.headers.common['Authorization'];
  }
}

export function clearAuth() {
  const keys = ['controlid_token', 'controlid_user', 'controlid_acks', 'controlid_silenced_condos'];
  keys.forEach(k => localStorage.removeItem(k));
  setAuthToken(null);
}

export default api;
