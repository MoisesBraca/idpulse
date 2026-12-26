import { Component } from 'react';

/**
 * Evita tela em branco: se um componente quebrar ao renderizar, mostra um aviso
 * com botão para tentar de novo, sem derrubar o restante do aplicativo.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', this.props.label || 'app', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          margin: '1.5rem auto',
          maxWidth: 460,
          padding: '1.1rem 1.25rem',
          borderRadius: 12,
          background: '#0b0f17',
          border: '1px solid rgba(239,68,68,0.45)',
          color: '#e2e8f0',
          textAlign: 'center',
        }}
      >
        <strong style={{ display: 'block', marginBottom: 6 }}>
          Algo deu errado{this.props.label ? ` em ${this.props.label}` : ''}.
        </strong>
        <div style={{ fontSize: '0.82rem', color: '#94a3b8', marginBottom: 12 }}>
          O restante do sistema continua funcionando. Se as chamadas estavam ativas, elas não foram interrompidas.
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          <button type="button" className="primary-btn" onClick={() => this.setState({ error: null })}>
            Tentar novamente
          </button>
          <button type="button" className="secondary-btn" onClick={() => window.location.reload()}>
            Recarregar tela
          </button>
        </div>
      </div>
    );
  }
}
