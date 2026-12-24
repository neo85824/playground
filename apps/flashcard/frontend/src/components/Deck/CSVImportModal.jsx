import { useState, useRef } from 'react';
import ImportPreview, { ImportButtons, useImport } from './ImportPreview';
import Sheet from '../Shared/Sheet';

export default function CSVImportModal({ deckId, onClose, onImported }) {
  const [file, setFile] = useState(null);
  const state = useImport(deckId, file && { file }, onImported);
  const inputRef = useRef();

  function handleFile(f) {
    if (!f) return;
    setFile(f);
    state.reset();
  }

  function handleDrop(e) {
    e.preventDefault();
    handleFile(e.dataTransfer.files[0]);
  }

  return (
    <Sheet title="Import CSV" onClose={onClose}>
      <p className="meta">Two columns, word and translation, separated by commas, tabs or semicolons.</p>
      <button type="button" className="drop" onDrop={handleDrop} onDragOver={(e) => e.preventDefault()} onClick={() => inputRef.current.click()}>
        {file ? <span className="drop-name">{file.name}</span> : <span>Drop a CSV file here, or choose one</span>}
      </button>
      <input ref={inputRef} type="file" accept=".csv,.tsv,.txt" hidden onChange={(e) => handleFile(e.target.files[0])} />
      <ImportPreview state={state} />
      <ImportButtons state={state} onClose={onClose} />
    </Sheet>
  );
}
