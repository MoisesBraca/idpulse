export default function ConfirmModal({ message, onConfirm, onCancel }) {
  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: '380px', textAlign: 'center' }}>
        <h2 style={{ color: 'var(--offline)', marginBottom: '1rem', justifyContent: 'center' }}>ATENÇÃO</h2>
        <p style={{ color: 'var(--muted)', marginBottom: '2rem' }}>{message}</p>
        <div className="modal-actions" style={{ justifyContent: 'center' }}>
          <button className="secondary-btn" onClick={onCancel}>Cancelar</button>
          <button className="primary-btn" style={{ background: 'var(--offline)' }} onClick={onConfirm}>Confirmar</button>
        </div>
      </div>
    </div>
  );
}
