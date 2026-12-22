import { useState, useEffect, useCallback } from 'react';
import api from '../api/client';
import {
  Users, Plus, Pencil, Trash2, ShieldCheck, Eye, EyeOff, User, Lock, KeyRound, Headphones,
} from 'lucide-react';

function UserModal({ user, onClose, onSave }) {
  const isEdit = !!user;
  const [form, setForm] = useState(
    user
      ? { name: user.name, username: user.username, password: '', role: user.role }
      : { name: '', username: '', password: '', role: 'viewer' }
  );
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handle = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = () => {
    setError('');
    if (!form.name.trim() || !form.username.trim()) {
      setError('Preencha nome e login.');
      return;
    }
    if (!isEdit && !form.password.trim()) {
      setError('Defina uma senha.');
      return;
    }
    if (form.password && form.password.length < 8) {
      setError('A senha deve ter pelo menos 8 caracteres.');
      return;
    }
    onSave(form);
  };

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-header">
          <h2>
            <span className="modal-icon">{isEdit ? <Pencil size={18} /> : <Plus size={18} />}</span>
            {isEdit ? 'Editar' : 'Novo'} Funcionário
          </h2>
          <p>{isEdit ? 'Atualize os dados do funcionário' : 'Cadastre um novo funcionário no sistema'}</p>
        </div>
        {error && (
          <div style={{
            color: 'var(--offline)', marginBottom: '1rem', padding: '0.5rem',
            background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)',
            fontSize: '0.875rem',
          }}>
            {error}
          </div>
        )}
        <div className="form-grid">
          <div className="form-group">
            <label>Nome Completo</label>
            <input type="text" value={form.name} onChange={handle('name')} placeholder="Ex: João Silva" autoFocus />
          </div>
          <div className="form-grid-2">
            <div className="form-group">
              <label>Login</label>
              <input type="text" value={form.username} onChange={handle('username')} placeholder="Ex: joao" />
            </div>
            <div className="form-group">
              <label>{isEdit ? 'Nova Senha (vazio = manter)' : 'Senha'}</label>
              <div className="password-input-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={form.password}
                  onChange={handle('password')}
                  placeholder={isEdit ? '••••••' : 'Defina uma senha'}
                />
                <button
                  type="button"
                  className="password-eye-btn"
                  onClick={() => setShowPassword(s => !s)}
                  title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>
          </div>
          <div className="form-group">
            <label>Nível de Acesso</label>
            <div className="type-cards">
              <button
                type="button"
                className={`type-card ${form.role === 'admin' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, role: 'admin' })}
              >
                <ShieldCheck size={22} />
                <span className="type-card-name">Admin</span>
                <span className="type-card-sub">Acesso total</span>
              </button>
              <button
                type="button"
                className={`type-card ${form.role === 'operator' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, role: 'operator' })}
              >
                <Headphones size={22} />
                <span className="type-card-name">Operador</span>
                <span className="type-card-sub">Atende &amp; abre porta</span>
              </button>
              <button
                type="button"
                className={`type-card ${form.role === 'viewer' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, role: 'viewer' })}
              >
                <Eye size={22} />
                <span className="type-card-name">Viewer</span>
                <span className="type-card-sub">Apenas visualiza</span>
              </button>
            </div>
          </div>
        </div>
        <div className="modal-actions">
          <button className="secondary-btn" onClick={onClose}>Cancelar</button>
          <button className="primary-btn" onClick={submit}>
            {isEdit ? <><Pencil size={15} /> Salvar</> : <><Plus size={15} /> Criar</>}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDialog({ message, onConfirm, onCancel }) {
  return (
    <div className="modal-overlay" style={{ zIndex: 9999 }}>
      <div className="modal" style={{ maxWidth: '320px', textAlign: 'center' }}>
        <h3 style={{ marginBottom: '1rem', color: 'var(--text-bright)' }}>Confirmação</h3>
        <p style={{ color: 'var(--muted)' }}>{message}</p>
        <div className="modal-actions" style={{ marginTop: '1.5rem', justifyContent: 'center', gap: '1rem' }}>
          <button className="secondary-btn" onClick={onCancel}>Cancelar</button>
          <button className="primary-btn" onClick={onConfirm} style={{ background: 'var(--offline)', borderColor: 'var(--offline)' }}>Confirmar</button>
        </div>
      </div>
    </div>
  );
}

export default function UserManager() {
  const [users, setUsers] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [editUser, setEditUser] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api.get('/users');
      setUsers(r.data);
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao carregar usuários');
    }
  }, []);

  useEffect(() => {
    let active = true;
    api.get('/users')
      .then((r) => {
        if (!active) return;
        setUsers(r.data);
        setError('');
      })
      .catch((err) => {
        if (!active) return;
        setError(err.response?.data?.error || 'Erro ao carregar usuários');
      });
    return () => { active = false; };
  }, []);

  const handleSave = async (form) => {
    try {
      if (editUser) {
        const data = { ...form };
        if (!data.password) delete data.password;
        data.active = editUser.active;
        await api.put(`/users/${editUser.id}`, data);
      } else {
        await api.post('/users', form);
      }
      setShowModal(false);
      setEditUser(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao salvar');
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/users/${id}`);
      setConfirmDel(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao excluir');
      setConfirmDel(null);
    }
  };

  const toggleRole = async (u) => {
    const order = ['viewer', 'operator', 'admin'];
    const nextIdx = (order.indexOf(u.role) + 1) % order.length;
    const newRole = order[nextIdx];
    try {
      await api.put(`/users/${u.id}`, { name: u.name, username: u.username, role: newRole, active: u.active });
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao alterar permissão');
    }
  };

  const toggleActive = async (u) => {
    try {
      await api.put(`/users/${u.id}`, { name: u.name, username: u.username, role: u.role, active: !u.active });
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao alterar status');
    }
  };

  return (
    <div className="user-manager">
      <div className="um-header">
        <div>
          <h2><Users size={20} /> Funcionários</h2>
          <p>{users.length} cadastrado{users.length !== 1 ? 's' : ''}</p>
        </div>
        <button className="primary-btn" onClick={() => { setEditUser(null); setShowModal(true); }}>
          <Plus size={16} /> Novo Funcionário
        </button>
      </div>

      {error && (
        <div style={{
          color: 'var(--offline)', margin: '0 2rem 1rem', padding: '0.75rem',
          background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)',
          fontSize: '0.875rem',
        }}>
          {error}
        </div>
      )}

      <div className="um-grid">
        {users.map(u => (
          <div key={u.id} className={`um-card ${!u.active ? 'um-inactive' : ''}`}>
            <div className="um-card-top">
              <div className="um-avatar">{u.name.charAt(0).toUpperCase()}</div>
              <div className="um-info">
                <h3>{u.name}</h3>
                <span className="um-login"><User size={11} /> {u.username}</span>
              </div>
              <span className={`um-role-badge ${u.role}`}>
                {u.role === 'admin'
                  ? <><ShieldCheck size={11} /> Admin</>
                  : u.role === 'operator'
                    ? <><Headphones size={11} /> Operador</>
                    : <><Eye size={11} /> Viewer</>}
              </span>
            </div>
            {!u.active && <div className="um-inactive-banner">Conta desativada</div>}
            <div className="um-actions">
              <button className="icon-btn" onClick={() => toggleRole(u)} title="Alternar nível (Viewer → Operador → Admin)">
                <KeyRound size={14} />
              </button>
              <button className="icon-btn" onClick={() => toggleActive(u)} title={u.active ? 'Desativar' : 'Reativar'}>
                {u.active ? <Lock size={14} /> : <ShieldCheck size={14} />}
              </button>
              <button className="icon-btn" onClick={() => { setEditUser(u); setShowModal(true); }} title="Editar">
                <Pencil size={14} />
              </button>
              <button className="icon-btn delete" onClick={() => setConfirmDel(u.id)} title="Excluir">
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
        {users.length === 0 && (
          <div className="empty-state">
            <div className="empty-icon"><Users size={36} /></div>
            <h3>Nenhum funcionário</h3>
            <p>Clique em "Novo Funcionário" para começar.</p>
          </div>
        )}
      </div>

      {showModal && (
        <UserModal
          user={editUser}
          onClose={() => { setShowModal(false); setEditUser(null); }}
          onSave={handleSave}
        />
      )}
      {confirmDel && (
        <ConfirmDialog
          message="Excluir este funcionário permanentemente?"
          onCancel={() => setConfirmDel(null)}
          onConfirm={() => handleDelete(confirmDel)}
        />
      )}
    </div>
  );
}
