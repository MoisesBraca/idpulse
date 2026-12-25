import { AlertTriangle, CheckCircle2, PhoneOff, ShieldAlert, X } from 'lucide-react';

export default function ToastContainer({ toasts, onDismiss, onClickToast }) {
  if (!toasts.length) return null;

  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div
          key={t.id}
          className={`toast toast-${t.type} ${(t.condoId && t.deviceId) ? 'toast-clickable' : ''}`}
          onClick={(t.condoId && t.deviceId && onClickToast) ? () => { onClickToast(t.condoId, t.deviceId); onDismiss(t.id); } : undefined}
        >
          <div className="toast-icon">
            {t.type === 'vpn'
              ? <ShieldAlert size={20} />
              : t.type === 'offline' || t.type === 'critical' || t.type === 'error' || t.type === 'warning'
                ? <AlertTriangle size={20} />
                : t.type === 'sip'
                  ? <PhoneOff size={20} />
                  : <CheckCircle2 size={20} />}
          </div>
          <div className="toast-body">
            <div className="toast-title">
              {t.type === 'vpn'
                ? 'ALERTA VPN'
                : t.type === 'critical'
                  ? 'CRÍTICO'
                  : t.type === 'error'
                    ? 'ERRO'
                    : t.type === 'warning'
                      ? 'AVISO'
                      : t.type === 'success'
                        ? 'CENTRAL VOIP'
                        : t.type === 'offline'
                          ? 'OFFLINE'
                          : t.type === 'sip'
                            ? 'SIP OFF'
                            : 'ONLINE'}
            </div>
            <div className="toast-msg">{t.message}</div>
          </div>
          <button
            className="icon-btn"
            onClick={(e) => { e.stopPropagation(); onDismiss(t.id); }}
            style={{ width: 24, height: 24 }}
          >
            <X size={14} />
          </button>
          <div className="toast-progress" style={{ animationDuration: `${t.duration}ms` }} />
        </div>
      ))}
    </div>
  );
}
