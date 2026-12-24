import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, updateDeck, addCard, updateCard, deleteCards, restoreCards, getFolders, exportDeckCSV, reason } from '../api';
import { hasKana, langOf } from '@shared/js/text.js';
import StudyStatus from '../components/Shared/StudyStatus';
import Sheet from '../components/Shared/Sheet';
import TopNav from '../components/Shared/TopNav';
import { useLoad } from '../lib/useLoad';
import CSVImportModal from '../components/Deck/CSVImportModal';
import ImportPreview, { ImportButtons, useImport } from '../components/Deck/ImportPreview';

const UNDO_MS = 10000;
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const PencilIcon = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M14.7 2.3a1 1 0 011.4 0l1.6 1.6a1 1 0 010 1.4l-1.6 1.6-3-3zM12 5l3 3-8.5 8.5H3.5v-3z" /></svg>
);
const TrashIcon = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
);

const MODES = [
  { label: 'Spaced Rep', sub: 'The cards that are due', path: 'sr', min: 1 },
  { label: 'Learn Mode', sub: 'Got it or still learning', path: 'learn', min: 1 },
  { label: 'Quiz Mode', sub: 'Choose or type', path: 'quiz', min: 4 },
  { label: 'Card Mode', sub: 'Flip through them', path: 'cards', min: 1 },
];

function PasteImport({ deckId, onClose, onImported }) {
  const [text, setText] = useState('');
  const state = useImport(deckId, text.trim() ? { text } : null, onImported);
  return (
    <Sheet title="Paste text" onClose={onClose}>
      <p className="meta">One card per line: word, then a tab or a comma, then the translation.</p>
      <textarea
        autoFocus className="input paste" aria-label="Cards, one per line" rows={8}
        value={text} onChange={e => setText(e.target.value)}
        disabled={state.importing || !!state.result}
        placeholder={'hello\thola\ngoodbye\tadiós'}
      />
      <ImportPreview state={state} />
      <ImportButtons state={state} onClose={onClose} />
    </Sheet>
  );
}

export default function DeckView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [deck, setDeck] = useState(null);
  const [cards, setCards] = useState([]);
  const [search, setSearch] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [editCardId, setEditCardId] = useState(null);
  const [editWord, setEditWord] = useState('');
  const [editTranslation, setEditTranslation] = useState('');
  const [newWord, setNewWord] = useState('');
  const [newTranslation, setNewTranslation] = useState('');
  const [addingCard, setAddingCard] = useState(false);
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedCards, setSelectedCards] = useState(new Set());
  const [editingDeckInfo, setEditingDeckInfo] = useState(false);
  const [editDeckName, setEditDeckName] = useState('');
  const [editDeckDescription, setEditDeckDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [folders, setFolders] = useState([]);
  const [undo, setUndo] = useState(null); // { cards, error }
  const working = useRef(false);

  const show = (data) => { setDeck(data); setCards(data.cards); };
  const { status, retry, setMissing } = useLoad(id, async () => {
    // Without the folders the deck is still usable: only the choice of folder is left out.
    const [data, list] = await Promise.all([getDeck(id), getFolders().catch(() => [])]);
    return () => { show(data); setFolders(list); };
  });
  useEffect(() => {
    if (!undo || undo.error) return undefined;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  // Selecting never reaches a card that the search hides.
  useEffect(() => { setSelectedCards(new Set()); }, [search, id]);

  async function load() {
    try {
      show(await getDeck(id));
    } catch (e) {
      if (e.response?.status === 404) setMissing();
      else setProblem(`The list could not be updated. ${reason(e)}`);
    }
  }

  /** Saves one change at a time. `failed` starts the sentence shown when it does not work. */
  async function save(failed, change) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem('');
    try {
      await change();
      await load();
    } catch (e) {
      setProblem(`${failed} ${reason(e)}`);
      if (e.response?.status === 404) await load(); // the card or the whole deck is gone
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function handleAddCard(e) {
    e.preventDefault();
    if (!newWord.trim() || !newTranslation.trim()) return;
    save('The card was not added.', async () => {
      await addCard(id, { word: newWord.trim(), translation: newTranslation.trim() });
      setNewWord('');
      setNewTranslation('');
      setAddingCard(false);
    });
  }

  function startEditDeckInfo() {
    setEditDeckName(deck.name);
    setEditDeckDescription(deck.description || '');
    setEditingDeckInfo(true);
  }

  function handleSaveDeckInfo() {
    if (!editDeckName.trim()) return;
    save('The deck was not saved.', async () => {
      await updateDeck(id, { name: editDeckName.trim(), description: editDeckDescription.trim() || null });
      setEditingDeckInfo(false);
    });
  }

  function handleSaveEdit(cardId) {
    if (!editWord.trim() || !editTranslation.trim()) return;
    save('The card was not saved.', async () => {
      await updateCard(cardId, { word: editWord.trim(), translation: editTranslation.trim() });
      setEditCardId(null);
    });
  }

  /** Deletes, and keeps what came back so that it can be put back. */
  async function remove(ids) {
    const { cards: gone } = await deleteCards(ids); // all of them or none
    if (gone.length) setUndo((previous) => ({ cards: [...(previous?.cards ?? []), ...gone] }));
  }

  function handleDelete(cardId) {
    if (!confirm('Delete this card?')) return;
    save('The card was not deleted.', () => remove([cardId]));
  }

  async function handleUndo() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await restoreCards(undo.cards);
      setUndo(null);
      await load();
    } catch (e) {
      setUndo({ cards: undo.cards, error: `Could not bring back ${plural(undo.cards.length, 'card')}. ${reason(e)}` });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function moveTo(folderId) {
    save('The deck was not moved.', () => updateDeck(id, { folder_id: folderId ? Number(folderId) : null }));
  }

  function handleExport() {
    window.location.href = exportDeckCSV(id);
  }

  function enterBulkMode() {
    setBulkMode(true);
    setSelectedCards(new Set());
    setEditCardId(null);
  }

  function exitBulkMode() {
    setBulkMode(false);
    setSelectedCards(new Set());
  }

  function toggleSelectCard(cardId) {
    const next = new Set(selectedCards);
    if (next.has(cardId)) next.delete(cardId);
    else next.add(cardId);
    setSelectedCards(next);
  }

  function toggleSelectAll() {
    if (selectedCards.size === filtered.length && filtered.length > 0) {
      setSelectedCards(new Set());
    } else {
      setSelectedCards(new Set(filtered.map(c => c.id)));
    }
  }

  function handleBulkDelete() {
    if (!confirm(`Delete ${selectedCards.size} card(s)?`)) return;
    save('The cards were not deleted.', async () => {
      await remove([...selectedCards]);
      exitBulkMode();
    });
  }

  const filtered = search.trim()
    ? cards.filter(c =>
        c.word.toLowerCase().includes(search.toLowerCase()) ||
        c.translation.toLowerCase().includes(search.toLowerCase())
      )
    : cards;

  if (status !== 'ready' || !deck) return <StudyStatus status={status} onRetry={retry} />;

  const allSelected = filtered.length > 0 && selectedCards.size === filtered.length;
  const japanese = hasKana(cards.map((c) => c.word));

  return (
    <div className="app deck-page">
      <TopNav />
      <main>
        <button type="button" className="back" onClick={() => navigate('/')}>← Back</button>
        <div className="split">
          <div className="split-side">
            <div data-testid="deck-head" className="deck-info">
              {editingDeckInfo ? (
                <form className="fields" onSubmit={(e) => { e.preventDefault(); handleSaveDeckInfo(); }}>
                  <input autoFocus className="input" aria-label="Deck name" placeholder="Deck name" value={editDeckName} onChange={e => setEditDeckName(e.target.value)} />
                  <textarea className="input" aria-label="Description" placeholder="Description (optional)" rows={2} value={editDeckDescription} onChange={e => setEditDeckDescription(e.target.value)} />
                  <div className="btns">
                    <button type="submit" className="btn go" disabled={!editDeckName.trim() || busy}>{busy ? 'Saving…' : 'Save'}</button>
                    <button type="button" className="btn" onClick={() => setEditingDeckInfo(false)}>Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  <h1 lang={langOf(deck.name, japanese)}>{deck.name}</h1>
                  {deck.description && <p className="meta" lang={langOf(deck.description)}>{deck.description}</p>}
                  <p className="meta">{plural(cards.length, 'card')}</p>
                  <div className="deck-manage">
                    <button type="button" className="btn" onClick={startEditDeckInfo}>Edit deck</button>
                    {folders.length > 0 && (
                      <label className="move">
                        <span>Folder</span>
                        <select className="input" value={deck.folder_id ?? ''} disabled={busy} onChange={(e) => moveTo(e.target.value)}>
                          <option value="">No folder</option>
                          {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="modes">
              {MODES.map(({ label, sub, path, min }) => (
                <button type="button" key={path} className={path === 'sr' ? 'mode main-mode' : 'mode'} onClick={() => navigate(`/decks/${id}/${path}`)} disabled={cards.length < min}>
                  <b>{label}</b>
                  <span>{cards.length < min && min > 1 ? `Needs ${min} cards` : sub}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="split-main">
            <div className="cards-toolbar" data-testid="cards-toolbar">
              <h2>Cards</h2>
              <input className="input search" type="search" aria-label="Search cards" placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} />
              {!bulkMode && (
                <div className="btns">
                  <button type="button" className="btn" onClick={() => setShowPaste(true)}>Paste text</button>
                  <button type="button" className="btn" onClick={() => setShowImport(true)}>Import CSV</button>
                  <button type="button" className="btn" onClick={handleExport}>Export CSV</button>
                  {cards.length > 0 && <button type="button" className="btn" onClick={enterBulkMode}>Select</button>}
                </div>
              )}
            </div>

            {bulkMode && (
              <div className="bulk" data-testid="bulk">
                <label className="check">
                  <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
                  {selectedCards.size > 0 ? `${selectedCards.size} selected` : 'Select all'}
                </label>
                {selectedCards.size > 0 && <button type="button" className="btn bad" onClick={handleBulkDelete} disabled={busy}>Delete</button>}
                <button type="button" className="btn plain end" onClick={exitBulkMode}>Cancel</button>
              </div>
            )}

            {addingCard && (
              <form className="card-form" onSubmit={handleAddCard}>
                <input autoFocus className="input" aria-label="Word" placeholder="Word" value={newWord} onChange={e => setNewWord(e.target.value)} />
                <input className="input" aria-label="Translation" placeholder="Translation" value={newTranslation} onChange={e => setNewTranslation(e.target.value)} />
                <button type="submit" className="btn go" disabled={busy || !newWord.trim() || !newTranslation.trim()}>{busy ? 'Saving…' : 'Save'}</button>
                <button type="button" className="btn" onClick={() => setAddingCard(false)}>Cancel</button>
              </form>
            )}

            {filtered.length === 0 && !addingCard ? (
              <p className="state">{search ? 'No cards match your search' : 'No cards yet. Add one, or import a CSV.'}</p>
            ) : (
              <ul className="card-list">
                {filtered.map((card) => (
                  <li
                    key={card.id} data-testid="card"
                    className={bulkMode && selectedCards.has(card.id) ? 'card-row chosen' : bulkMode ? 'card-row picking' : 'card-row'}
                    onClick={() => bulkMode && toggleSelectCard(card.id)}
                  >
                    {bulkMode && (
                      <label className="pick" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Select ${card.word}`} checked={selectedCards.has(card.id)} onChange={() => toggleSelectCard(card.id)} />
                      </label>
                    )}
                    {!bulkMode && editCardId === card.id ? (
                      <form className="card-form" onSubmit={(e) => { e.preventDefault(); handleSaveEdit(card.id); }} onKeyDown={(e) => { if (e.key === 'Escape') setEditCardId(null); }}>
                        <input autoFocus className="input" aria-label="Word" value={editWord} onChange={e => setEditWord(e.target.value)} />
                        <input className="input" aria-label="Translation" value={editTranslation} onChange={e => setEditTranslation(e.target.value)} />
                        <button type="submit" className="btn go" disabled={busy || !editWord.trim() || !editTranslation.trim()}>{busy ? 'Saving…' : 'Save'}</button>
                        <button type="button" className="btn" onClick={() => setEditCardId(null)}>Cancel</button>
                      </form>
                    ) : (
                      <>
                        <div className="card-text">
                          <span className="card-word" data-testid="card-word" lang={langOf(card.word, japanese)}>{card.word}</span>
                          <span className="card-translation" lang={langOf(card.translation)}>{card.translation}</span>
                        </div>
                        {!bulkMode && (
                          <div className="card-acts">
                            <button type="button" title="Edit" aria-label="Edit" onClick={() => { setEditCardId(card.id); setEditWord(card.word); setEditTranslation(card.translation); }}><PencilIcon /></button>
                            <button type="button" title="Delete" aria-label="Delete" onClick={() => handleDelete(card.id)} disabled={busy}><TrashIcon /></button>
                          </div>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </main>

      <div className="bar">
        <button type="button" className="go" onClick={() => { setAddingCard(true); exitBulkMode(); }}>+ Add card</button>
      </div>

      {problem && <p role="alert" className={undo ? 'toast alert above' : 'toast alert'}><span>{problem}</span></p>}
      {undo && (
        <div data-testid="undo" role="status" className="toast">
          <span>{undo.error || (undo.cards.length === 1 ? `Deleted ${undo.cards[0].word}` : `Deleted ${undo.cards.length} cards`)}</span>
          <button type="button" onClick={handleUndo} disabled={busy}>Undo</button>
          {undo.error && <button type="button" onClick={() => setUndo(null)} aria-label="Dismiss">×</button>}
        </div>
      )}

      {showImport && <CSVImportModal deckId={id} onClose={() => setShowImport(false)} onImported={load} />}
      {showPaste && <PasteImport deckId={id} onClose={() => setShowPaste(false)} onImported={load} />}
    </div>
  );
}
