import { useEffect, useRef, useState } from 'react';
import { importCSV, previewImport, reason } from '../../api';

const ENCODINGS = [
  ['utf-8', 'UTF-8'], ['big5', 'Traditional Chinese (Big5)'], ['shift_jis', 'Japanese (Shift_JIS)'],
  ['utf-16le', 'UTF-16 (LE)'], ['utf-16be', 'UTF-16 (BE)'], ['gb18030', 'Simplified Chinese (GB18030)'],
  ['euc-jp', 'Japanese (EUC-JP)'], ['windows-1252', 'Western (Windows-1252)'],
];
const SEPARATORS = { ',': 'commas', '\t': 'tabs', ';': 'semicolons' };
const ROWS_SHOWN = 10;

const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * The server's reading of a file or pasted text, and the import of exactly that. `source` is
 * { file } or { text }, or null while there is nothing to read.
 */
export function useImport(deckId, source, onImported) {
  const [encoding, setEncoding] = useState('');
  const [skipDuplicates, setSkipDuplicates] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState({}); // { key, preview | error }
  const [importing, setImporting] = useState(false);
  const [failed, setFailed] = useState('');
  const [result, setResult] = useState(null);
  const duplicatesAtFailure = useRef(null); // as they were when an import failed

  const { file, text } = source || {};
  const key = source ? `${attempt}|${encoding}|${file ? `${file.name}|${file.size}|${file.lastModified}` : text}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let current = true; // an answer to an earlier text or file is ignored
    const timer = setTimeout(() => {
      previewImport(deckId, { file, text, encoding })
        .then((preview) => {
          if (!current) return;
          // More duplicates than before means the failed import did arrive: don't offer to add it again.
          if (duplicatesAtFailure.current !== null && preview.duplicates > duplicatesAtFailure.current) setSkipDuplicates(true);
          duplicatesAtFailure.current = null;
          setAnswer({ key, file, preview });
        })
        .catch((e) => current && setAnswer({ key, file, error: reason(e) }));
    }, file ? 0 : 300); // not on every keystroke
    return () => { current = false; clearTimeout(timer); };
  }, [deckId, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = answer.key === key;
  // While typing, the last reading stays up; a newly chosen file never shows the one before it.
  const preview = key && answer.file === file ? answer.preview : undefined;
  const count = ready && preview ? preview.importable - (skipDuplicates ? preview.duplicates : 0) : 0;

  async function run() {
    if (importing || !count) return;
    setImporting(true);
    setFailed('');
    try {
      const upload = file || new File([text], 'pasted.txt', { type: 'text/plain' });
      setResult(await importCSV(deckId, upload, { skipDuplicates, encoding }));
      onImported?.();
    } catch (e) {
      setFailed(`Import failed. ${reason(e)}`);
      duplicatesAtFailure.current = preview.duplicates;
      setAttempt((n) => n + 1); // if it did arrive, the new preview shows the rows as duplicates
    } finally {
      setImporting(false);
    }
  }

  return {
    file, preview, count, ready, importing, failed, result, run,
    error: ready ? answer.error : undefined,
    reading: Boolean(key) && !ready,
    retry: () => setAttempt((n) => n + 1),
    encoding, setEncoding, skipDuplicates, setSkipDuplicates,
    reset() { duplicatesAtFailure.current = null; setEncoding(''); setSkipDuplicates(false); setFailed(''); setResult(null); },
  };
}

export default function ImportPreview({ state }) {
  const { preview, error, reading, failed, result, file } = state;
  if (result) {
    return <p role="status" className="import done-note">{result.imported} added, {result.skipped} skipped</p>;
  }
  return (
    <div data-testid="import-preview" className="import">
      {failed && <p role="alert" className="alert">{failed}</p>}
      {error && (
        <p role="alert" className="alert">
          Could not read it. {error}
          <button type="button" className="btn" onClick={state.retry}>Retry</button>
        </p>
      )}
      {reading && <p className="meta">Reading…</p>}
      {/* Also offered when the chosen encoding could not be read, so that another one can be chosen. */}
      {file && (state.encoding || (preview && !error)) && (
        <label className="import-encoding">
          <span className="label">Text looks wrong? Read it as</span>
          <select className="input" value={state.encoding || preview.encoding} onChange={(e) => state.setEncoding(e.target.value)}>
            {ENCODINGS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      )}
      {!error && preview && (
        <>
          <p className="import-count">
            {plural(preview.importable, 'card')}
            {preview.duplicates > 0 && `, ${preview.duplicates} already there`}
            {preview.skipped.length > 0 && `, ${plural(preview.skipped.length, 'row')} left out`}
          </p>
          <p className="meta">
            Columns separated by {SEPARATORS[preview.delimiter]}.{' '}
            {preview.header.found
              ? `Header found: ${preview.header.word} and ${preview.header.translation}.`
              : 'No header: the first column is the word, the second the translation.'}
          </p>
          {preview.rows.some((row) => `${row.word}${row.translation}`.includes('\ufffd')) && (
            <p className="warn">Some characters could not be read (shown as {'\ufffd'}).</p>
          )}
          {preview.rows.length > 0 && (
            <table className="import-rows">
              <tbody>
                {preview.rows.slice(0, ROWS_SHOWN).map((row) => (
                  <tr key={row.line}>
                    <td>{row.word}</td>
                    <td>{row.translation}</td>
                    <td className="warn">{row.status === 'duplicate' && 'duplicate'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {preview.rows.length > ROWS_SHOWN && <p className="meta">and {preview.rows.length - ROWS_SHOWN} more</p>}
          {preview.skipped.slice(0, 3).map((row) => (
            <p key={row.line} className="meta">Line {row.line}, {row.reason}: {row.text.slice(0, 80)}</p>
          ))}
          {preview.duplicates > 0 && (
            <label className="check">
              <input type="checkbox" checked={state.skipDuplicates} onChange={(e) => state.setSkipDuplicates(e.target.checked)} />
              Skip duplicates
            </label>
          )}
        </>
      )}
    </div>
  );
}

/** Cancel and Import, or Done once it is in. */
export function ImportButtons({ state, onClose }) {
  return (
    <div className="sheet-foot">
      <button type="button" className="btn" onClick={onClose}>{state.result ? 'Done' : 'Cancel'}</button>
      {!state.result && (
        <button type="button" className="btn go" onClick={state.run} disabled={!state.count || state.importing}>
          {state.importing ? 'Importing…' : state.count ? `Import ${plural(state.count, 'card')}` : 'Import'}
        </button>
      )}
    </div>
  );
}
