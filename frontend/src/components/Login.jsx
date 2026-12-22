import { useState } from 'react';
import api from '../api/client';
import { User, Lock, LogIn, AlertTriangle, Activity, Eye, EyeOff, X } from 'lucide-react';
import './Login.css';

const LEGAL_CONTENT = {
  privacy: {
    title: "Política de Privacidade — Primo's (ID Pulse)",
    paragraphs: [
      {
        label: '1. Finalidade dos Dados:',
        text: "O sistema ID Pulse, desenvolvido e operado por Primo's, coleta e trata apenas os dados operacionais estritamente necessários ao monitoramento de disponibilidade, alertas e auditoria de acessos.",
      },
      {
        label: '2. Segurança e Criptografia (LGPD):',
        text: 'Credenciais de dispositivos, tokens de integração e backups exportados são protegidos com criptografia AES-256-GCM. Todas as ações realizadas pelos usuários ficam registradas em trilha de auditoria.',
      },
      {
        label: '3. Controle de Acesso:',
        text: 'O acesso às informações, relatórios e transmissões de vídeo ao vivo é restrito a usuários autenticados, respeitando os perfis de permissão cadastrados (Visualizador, Operador ou Administrador).',
      },
      {
        label: '4. Contato:',
        text: "Solicitações ou dúvidas relacionadas à privacidade e proteção de dados devem ser encaminhadas diretamente à administração responsável pela plataforma Primo's.",
      },
    ],
  },
  terms: {
    title: "Termos de Uso — Primo's (ID Pulse)",
    paragraphs: [
      {
        label: '1. Acesso Autorizado:',
        text: "O uso da plataforma ID Pulse (Primo's) é pessoal, intransferível e restrito a usuários devidamente cadastrados e autorizados.",
      },
      {
        label: '2. Sigilo de Credenciais:',
        text: 'O usuário é integralmente responsável pela guarda de sua senha e por todas as operações executadas em sua conta, incluindo comandos remotos e consultas de registros.',
      },
      {
        label: '3. Auditoria:',
        text: 'Para garantia de segurança e rastreabilidade, acessos, alterações de configuração, acionamentos e emissão de relatórios são registrados com data, hora e identificação do operador.',
      },
      {
        label: '4. Propriedade Intelectual:',
        text: "Todo o software, identidade visual e recursos do ID Pulse são de propriedade exclusiva de Primo's, sendo proibida a cópia, redistribuição ou engenharia reversa sem autorização prévia.",
      },
    ],
  },
};

export default function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [legalModal, setLegalModal] = useState(null); // 'privacy' | 'terms' | null

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('Preencha todos os campos');
      return;
    }
    if (password.length < 4) {
      setError('A senha deve ter pelo menos 4 caracteres');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await api.post('/login', { username, password });
      onLogin(res.data.user, res.data.token);
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao conectar');
    } finally {
      setLoading(false);
    }
  };

  const activeLegal = legalModal ? LEGAL_CONTENT[legalModal] : null;

  return (
    <div className="idpulse-login-shell">
      {/* Arte de Fundo Exclusiva ID Pulse (100% vetorial, leve e offline) */}
      <div className="idpulse-login-bg" aria-hidden="true">
        <div className="idpulse-login-glow-1" />
        <div className="idpulse-login-glow-2" />
        <div className="idpulse-login-dots" />

        <svg className="idpulse-login-svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
          <defs>
            <linearGradient id="idpulseGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#a3e635" stopOpacity="0" />
              <stop offset="25%" stopColor="#a3e635" stopOpacity="0.75" />
              <stop offset="55%" stopColor="#bef264" stopOpacity="1" />
              <stop offset="80%" stopColor="#38bdf8" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="idpulseWaveFill" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#a3e635" stopOpacity="0.10" />
              <stop offset="100%" stopColor="#a3e635" stopOpacity="0" />
            </linearGradient>
            <filter id="idpulseNeonBlur" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <path d="M 0 640 Q 360 560 720 620 T 1440 595 L 1440 900 L 0 900 Z" fill="url(#idpulseWaveFill)" opacity="0.7" />
          <path d="M 0 680 Q 420 730 820 650 T 1440 670" fill="none" stroke="rgba(163,230,53,0.10)" strokeWidth="1.2" />

          <g transform="translate(720, 440)">
            <circle r="190" fill="none" stroke="rgba(163,230,53,0.11)" strokeWidth="1" />
            <circle r="310" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" strokeDasharray="4 10" />
            <circle r="450" fill="none" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
            <circle r="190" fill="none" stroke="rgba(163,230,53,0.30)" strokeWidth="1.5" className="idpulse-pulse-ring" />
            <circle r="190" fill="none" stroke="rgba(56,189,248,0.20)" strokeWidth="1.2" className="idpulse-pulse-ring idpulse-pulse-ring-2" />
          </g>

          <g stroke="rgba(255,255,255,0.06)" strokeWidth="1">
            <line x1="140" y1="220" x2="310" y2="310" />
            <line x1="310" y1="310" x2="230" y2="560" />
            <line x1="140" y1="220" x2="430" y2="150" />
            <line x1="1120" y1="180" x2="1280" y2="290" />
            <line x1="1280" y1="290" x2="1180" y2="590" />
            <line x1="1180" y1="590" x2="1330" y2="700" />
          </g>
          <g className="idpulse-float-1">
            <circle cx="140" cy="220" r="3" fill="#a3e635" opacity="0.65" />
            <circle cx="310" cy="310" r="4" fill="#a3e635" opacity="0.45" />
            <circle cx="430" cy="150" r="2.5" fill="#38bdf8" opacity="0.6" />
            <circle cx="230" cy="560" r="3" fill="#a3e635" opacity="0.5" />
          </g>
          <g className="idpulse-float-2">
            <circle cx="1120" cy="180" r="3" fill="#38bdf8" opacity="0.65" />
            <circle cx="1280" cy="290" r="4" fill="#a3e635" opacity="0.55" />
            <circle cx="1180" cy="590" r="3.5" fill="#a3e635" opacity="0.45" />
            <circle cx="1330" cy="700" r="2.5" fill="#38bdf8" opacity="0.6" />
          </g>

          {/* Linha de Pulso na faixa inferior (nunca cruza atras do texto) */}
          <path
            d="M 0 765 L 260 765 L 305 765 L 332 738 L 354 798 L 380 708 L 408 806 L 434 752 L 465 765 L 940 765 L 975 765 L 1000 742 L 1022 792 L 1046 720 L 1072 798 L 1096 754 L 1126 765 L 1440 765"
            fill="none"
            stroke="rgba(163,230,53,0.10)"
            strokeWidth="1.8"
          />
          <path
            d="M 0 765 L 260 765 L 305 765 L 332 738 L 354 798 L 380 708 L 408 806 L 434 752 L 465 765 L 940 765 L 975 765 L 1000 742 L 1022 792 L 1046 720 L 1072 798 L 1096 754 L 1126 765 L 1440 765"
            fill="none"
            stroke="url(#idpulseGrad)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#idpulseNeonBlur)"
            opacity="0.55"
            className="idpulse-ecg-main"
          />
        </svg>
      </div>

      {/* Layout Split Executivo */}
      <main className="idpulse-login-main">
        <div className="idpulse-login-split">
          <div className="idpulse-login-hero">
            <div className="idpulse-hero-badge">
              <span className="idpulse-hero-dot" />
              <span>Primo&apos;s • Plataforma Inteligente</span>
            </div>
            <h1 className="idpulse-hero-title">
              Monitoramento inteligente com <span>precisão em tempo real</span>.
            </h1>
            <p className="idpulse-hero-desc">
              Acompanhe disponibilidade, alertas críticos, vídeo ao vivo e relatórios executivos em um só lugar, com segurança e agilidade 24 horas por dia.
            </p>
            <div className="idpulse-hero-metrics">
              <div>
                <div className="idpulse-hero-metric-val lime">24/7</div>
                <div className="idpulse-hero-metric-lbl">Tempo real</div>
              </div>
              <div className="idpulse-hero-sep" />
              <div>
                <div className="idpulse-hero-metric-val">AES-256</div>
                <div className="idpulse-hero-metric-lbl">Criptografado</div>
              </div>
              <div className="idpulse-hero-sep" />
              <div>
                <div className="idpulse-hero-metric-val">H.264</div>
                <div className="idpulse-hero-metric-lbl">Vídeo ao vivo</div>
              </div>
            </div>
          </div>

          <section className="idpulse-login-card">
            <div className="idpulse-card-top">
              <div className="idpulse-brand">
                <div className="idpulse-brand-icon">
                  <Activity size={24} strokeWidth={2.5} />
                </div>
                <div>
                  <div className="idpulse-brand-name">ID Pulse</div>
                  <div className="idpulse-brand-sub">by <strong>Primo&apos;s</strong></div>
                </div>
              </div>
              <span className="idpulse-restricted-pill">Acesso Restrito</span>
            </div>

            <div className="idpulse-card-heading">
              <h2>Entrar na sua conta</h2>
              <p>Digite seu usuário e senha para acessar o painel.</p>
            </div>

            <form onSubmit={handleSubmit} className="idpulse-form">
              {error && (
                <div className="idpulse-error">
                  <AlertTriangle size={15} />
                  <span>{error}</span>
                </div>
              )}

              <div className="idpulse-field">
                <label><User size={13} /> Usuário</label>
                <input
                  className="idpulse-input"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Digite seu login"
                  autoFocus
                  maxLength={50}
                />
              </div>

              <div className="idpulse-field">
                <label><Lock size={13} /> Senha</label>
                <div className="idpulse-pass-wrap">
                  <input
                    className="idpulse-input"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Digite sua senha"
                    maxLength={100}
                  />
                  <button
                    type="button"
                    className="idpulse-eye-btn"
                    onClick={() => setShowPassword((s) => !s)}
                    title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>

              <button type="submit" className="idpulse-submit-btn" disabled={loading}>
                {loading ? 'Entrando...' : <><LogIn size={16} /> Entrar no Sistema</>}
              </button>
            </form>

            <div className="idpulse-card-foot">
              <span>Conexão protegida • Auditoria ativa</span>
              <span className="online">● Online</span>
            </div>
          </section>
        </div>
      </main>

      {/* Rodapé com Privacidade e Termos de Uso */}
      <footer className="idpulse-login-footer">
        <div>© {new Date().getFullYear()} <strong>Primo&apos;s</strong> — ID Pulse. Todos os direitos reservados.</div>
        <div className="idpulse-footer-links">
          <button type="button" onClick={() => setLegalModal('privacy')}>Política de Privacidade</button>
          <span aria-hidden="true">•</span>
          <button type="button" onClick={() => setLegalModal('terms')}>Termos de Uso</button>
        </div>
      </footer>

      {/* Modal Legal */}
      {activeLegal && (
        <div
          className="idpulse-legal-backdrop"
          onClick={(e) => { if (e.target === e.currentTarget) setLegalModal(null); }}
        >
          <div className="idpulse-legal-modal" role="dialog" aria-modal="true" aria-label={activeLegal.title}>
            <div className="idpulse-legal-header">
              <h3>{activeLegal.title}</h3>
              <button type="button" className="idpulse-legal-close" onClick={() => setLegalModal(null)} aria-label="Fechar">
                <X size={18} />
              </button>
            </div>
            <div className="idpulse-legal-body">
              {activeLegal.paragraphs.map((item) => (
                <p key={item.label}>
                  <strong>{item.label}</strong> {item.text}
                </p>
              ))}
            </div>
            <div className="idpulse-legal-foot">
              <button type="button" className="idpulse-legal-ok" onClick={() => setLegalModal(null)}>
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
