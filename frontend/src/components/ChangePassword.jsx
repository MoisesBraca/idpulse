import { useState } from 'react';
import api from '../api/client';
import { Lock, KeyRound, AlertTriangle, ShieldCheck, LogOut, Eye, EyeOff } from 'lucide-react';

const MIN_LENGTH = 8;

export default function ChangePassword({ user, onDone, onLogout, onCancel }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!currentPassword || !newPassword || !confirmPassword) {
      setError('Preencha todos os campos');
      return;
    }
    if (newPassword.length < MIN_LENGTH) {
      setError(`A nova senha deve ter pelo menos ${MIN_LENGTH} caracteres`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('A confirmação não confere com a nova senha');
      return;
    }
    if (newPassword === currentPassword) {
      setError('A nova senha deve ser diferente da atual');
      return;
    }

    setLoading(true);
    try {
      const res = await api.post('/me/password', { currentPassword, newPassword });
      onDone(res.data.user, res.data.token);
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao trocar a senha');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-header">
          <div className="login-logo">
            <ShieldCheck size={28} color="#0a0d0b" />
          </div>
          <h1>{onCancel ? 'Trocar minha senha' : 'Defina uma nova senha'}</h1>
          <p>
            {onCancel
              ? `Olá, ${user?.name || user?.username}. Informe sua senha atual e escolha uma nova senha.`
              : `Olá, ${user?.name || user?.username}. Por segurança, troque a senha padrão antes de continuar.`}
          </p>
        </div>
        <form onSubmit={handleSubmit} className="login-form">
          {error && (
            <div className="login-error">
              <AlertTriangle size={14} /> {error}
            </div>
          )}
          <div className="login-field">
            <label><Lock size={14} /> Senha atual</label>
            <div className="password-input-wrap">
              <input
                type={showCurrent ? 'text' : 'password'}
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                placeholder="Senha usada para entrar"
                autoFocus
                maxLength={100}
              />
              <button
                type="button"
                className="password-eye-btn"
                onClick={() => setShowCurrent(s => !s)}
                title={showCurrent ? 'Ocultar senha' : 'Mostrar senha'}
                aria-label={showCurrent ? 'Ocultar senha' : 'Mostrar senha'}
              >
                {showCurrent ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>
          <div className="login-field">
            <label><KeyRound size={14} /> Nova senha</label>
            <div className="password-input-wrap">
              <input
                type={showNew ? 'text' : 'password'}
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                placeholder={`Mínimo de ${MIN_LENGTH} caracteres`}
                maxLength={100}
              />
              <button
                type="button"
                className="password-eye-btn"
                onClick={() => setShowNew(s => !s)}
                title={showNew ? 'Ocultar senha' : 'Mostrar senha'}
                aria-label={showNew ? 'Ocultar senha' : 'Mostrar senha'}
              >
                {showNew ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>
          <div className="login-field">
            <label><KeyRound size={14} /> Confirmar nova senha</label>
            <div className="password-input-wrap">
              <input
                type={showConfirm ? 'text' : 'password'}
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                placeholder="Repita a nova senha"
                maxLength={100}
              />
              <button
                type="button"
                className="password-eye-btn"
                onClick={() => setShowConfirm(s => !s)}
                title={showConfirm ? 'Ocultar senha' : 'Mostrar senha'}
                aria-label={showConfirm ? 'Ocultar senha' : 'Mostrar senha'}
              >
                {showConfirm ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>
          <button type="submit" className="login-btn" disabled={loading}>
            {loading ? 'Salvando...' : <><ShieldCheck size={16} /> Salvar nova senha</>}
          </button>
          <button
            type="button"
            className="secondary-btn"
            onClick={onCancel || onLogout}
            style={{ width: '100%', justifyContent: 'center', marginTop: '0.5rem' }}
          >
            {onCancel ? 'Cancelar' : <><LogOut size={14} /> Sair</>}
          </button>
        </form>
      </div>
    </div>
  );
}
