import { useState, useCallback, useRef, useEffect } from 'react';

export default function useToast() {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef({});

  const addToast = useCallback((type, message, condoId = null, deviceId = null) => {
    const id = Date.now() + Math.random();
    const duration = type === 'critical' ? 15000 : 6000;

    setToasts(p => [...p, { id, type, message, duration, condoId, deviceId }]);

    const timer = setTimeout(() => {
      setToasts(p => p.filter(t => t.id !== id));
      delete timersRef.current[id];
    }, duration + 300);
    timersRef.current[id] = timer;
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts(p => p.filter(t => t.id !== id));
    if (timersRef.current[id]) {
      clearTimeout(timersRef.current[id]);
      delete timersRef.current[id];
    }
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  return { toasts, addToast, dismissToast };
}
