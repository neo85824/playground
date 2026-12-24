import { useState, useRef } from 'react';
import ImportPreview, { ImportButtons, useImport } from './ImportPreview';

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
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">Import CSV</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl">×</button>
        </div>

        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          Two columns, word and translation, separated by commas, tabs or semicolons.
        </p>

        <div
          className="border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl p-6 text-center cursor-pointer hover:border-indigo-400 transition-colors"
          onDrop={handleDrop}
          onDragOver={(e) => e.preventDefault()}
          onClick={() => inputRef.current.click()}
        >
          <input ref={inputRef} type="file" accept=".csv,.tsv,.txt" className="hidden" onChange={(e) => handleFile(e.target.files[0])} />
          {file ? (
            <p className="text-indigo-600 dark:text-indigo-400 font-medium break-words">{file.name}</p>
          ) : (
            <p className="text-gray-400">Drop CSV here or click to browse</p>
          )}
        </div>

        <ImportPreview state={state} />
        <ImportButtons state={state} onClose={onClose} />
      </div>
    </div>
  );
}
