/** A panel over the page with a heading and a way out. Escape closes it too. */
export default function Sheet({ title, onClose, children }) {
  return (
    <div className="scrim" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="btn plain" onClick={onClose}>Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}
