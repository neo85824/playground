import { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { getFolders, getDecks, createDeck, deleteDeck, restoreDeck, updateDeck, createFolder, updateFolder, deleteFolder, reason } from '../api';
import { langOf } from '@shared/js/text.js';
import Folders from '../components/Folder/Folders';
import TopNav from '../components/Shared/TopNav';
import Today, { roundSize, useSummary } from '../components/Shared/Today';

function TrashIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
    </svg>
  );
}

const ICONS = {
  list: 'M3 4h14v2H3zm0 5h14v2H3zm0 5h14v2H3z',
  grid: 'M3 3h6v6H3zm8 0h6v6h-6zM3 11h6v6H3zm8 0h6v6h-6z',
};

/** The decks under their folders' names; with one folder chosen, just its decks. */
function sectionsOf(decks, folders, selected) {
  if (selected !== null) return [{ id: selected, name: folders.find((f) => f.id === selected)?.name ?? '', decks }];
  const sections = folders.map((f) => ({ id: f.id, name: f.name, decks: decks.filter((d) => d.folder_id === f.id) }));
  const rest = decks.filter((d) => !folders.some((f) => f.id === d.folder_id));
  sections.push({ id: null, name: folders.length ? 'No folder' : 'Decks', decks: rest });
  return sections.filter((section) => section.decks.length);
}

const UNDO_MS = 10_000;
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export default function Home() {
  const navigate = useNavigate();
  const [folders, setFolders] = useState([]);
  const [loaded, setLoaded] = useState({ folder: undefined, decks: null, failed: false });
  const [selectedFolder, setSelectedFolder] = useState(null);
  const [showNewDeck, setShowNewDeck] = useState(false);
  const [newDeckName, setNewDeckName] = useState('');
  const [newDeckDesc, setNewDeckDesc] = useState('');
  const [newDeckFolder, setNewDeckFolder] = useState('');
  const [viewMode, setViewMode] = useState(() => localStorage.getItem('deckViewMode') || 'list');
  const [editMode, setEditMode] = useState(false);
  const [selectedDecks, setSelectedDecks] = useState(new Set());
  const [showMoveDropdown, setShowMoveDropdown] = useState(false);
  const [showFolders, setShowFolders] = useState(false);
  const [changes, setChanges] = useState(0); // asks for the study figures again
  const [problem, setProblem] = useState('');
  const [undo, setUndo] = useState(null); // { decks, error } just deleted
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const requests = useRef(0);
  const folderNow = useRef(selectedFolder);
  folderNow.current = selectedFolder;

  useEffect(() => { loadFolders(); }, []);
  useEffect(() => {
    setSelectedDecks(new Set());
    setShowMoveDropdown(false);
    setProblem('');
    loadDecks();
  }, [selectedFolder]);
  useEffect(() => {
    if (!undo || undo.error || busy) return undefined;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo, busy]);

  // Decks of another folder are never shown, or selected, under this folder's name.
  const fresh = loaded.folder === selectedFolder;
  const decks = (fresh && loaded.decks) || [];
  const loading = !fresh || (!loaded.decks && !loaded.failed);

  async function loadFolders() {
    try {
      setFolders(await getFolders());
    } catch (e) {
      setProblem(`Could not load the folders. ${reason(e)}`);
    }
  }

  async function loadDecks() {
    const folder = folderNow.current;
    const request = ++requests.current; // only the answer to the latest request counts
    try {
      const data = await getDecks(folder === null ? undefined : folder);
      if (request === requests.current) setLoaded({ folder, decks: data, failed: false });
    } catch {
      if (request === requests.current) setLoaded((old) => ({ folder, decks: old.folder === folder ? old.decks : null, failed: true }));
    }
  }

  function reload() {
    setProblem('');
    setLoaded((old) => ({ ...old, failed: false }));
    loadFolders();
    loadDecks();
  }

  /** Runs one change at a time: a second tap while one is being saved does nothing. */
  async function oneAtATime(change) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem('');
    try {
      await change();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function openNewDeck() {
    setNewDeckFolder(selectedFolder ?? '');
    setShowNewDeck(true);
  }

  function handleCreateDeck(e) {
    e.preventDefault();
    if (!newDeckName.trim()) return;
    oneAtATime(async () => {
      let deck;
      try {
        deck = await createDeck({
          name: newDeckName.trim(),
          description: newDeckDesc.trim(),
          folder_id: newDeckFolder || null,
        });
      } catch (err) {
        return setProblem(`The deck was not created. ${reason(err)}`);
      }
      setNewDeckName('');
      setNewDeckDesc('');
      setShowNewDeck(false);
      navigate(`/decks/${deck.id}`);
    });
  }

  /** Deletes the decks, offers to take them back, and returns the ids of those that are still there. */
  async function removeDecks(ids) {
    const results = await Promise.allSettled(ids.map((id) => deleteDeck(id)));
    const gone = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.deck);
    // 404: it was already deleted elsewhere.
    const kept = ids.filter((_, i) => results[i].status === 'rejected' && results[i].reason.response?.status !== 404);
    if (gone.length) setUndo((old) => ({ decks: [...(old?.decks || []), ...gone] }));
    if (kept.length) {
      const why = reason(results.find((r) => r.status === 'rejected' && r.reason.response?.status !== 404).reason);
      setProblem(`${kept.length} of ${plural(ids.length, 'deck')} could not be deleted. ${why}`);
    }
    setChanges((n) => n + 1);
    await Promise.all([loadDecks(), loadFolders()]);
    return kept;
  }

  function handleUndo() {
    oneAtATime(async () => {
      const results = await Promise.allSettled(undo.decks.map((deck) => restoreDeck(deck)));
      const back = new Set(undo.decks.filter((_, i) => results[i].status === 'fulfilled').map((deck) => deck.id));
      const failed = results.find((r) => r.status === 'rejected');
      setUndo((old) => {
        const left = (old?.decks || []).filter((deck) => !back.has(deck.id));
        return left.length ? { decks: left, error: failed && `Could not bring back ${plural(left.length, 'deck')}. ${reason(failed.reason)}` } : null;
      });
      setChanges((n) => n + 1);
      await Promise.all([loadDecks(), loadFolders()]);
    });
  }

  function handleDeleteDeck(e, id) {
    e.stopPropagation();
    if (!confirm('Delete this deck and all its cards?')) return;
    oneAtATime(() => removeDecks([id]));
  }

  function setView(mode) {
    setViewMode(mode);
    localStorage.setItem('deckViewMode', mode);
  }

  function enterEditMode() {
    setEditMode(true);
    setSelectedDecks(new Set());
  }

  function exitEditMode() {
    setEditMode(false);
    setSelectedDecks(new Set());
    setShowMoveDropdown(false);
  }

  function toggleSelectDeck(id) {
    const next = new Set(selectedDecks);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedDecks(next);
  }

  function toggleSelectAll() {
    if (selectedDecks.size === decks.length && decks.length > 0) {
      setSelectedDecks(new Set());
    } else {
      setSelectedDecks(new Set(decks.map(d => d.id)));
    }
  }

  function handleBulkDelete() {
    if (!confirm(`Delete ${selectedDecks.size} deck(s) and all their cards?`)) return;
    oneAtATime(async () => {
      const kept = await removeDecks([...selectedDecks]);
      if (kept.length) setSelectedDecks(new Set(kept));
      else exitEditMode();
    });
  }

  function handleBulkMoveToFolder(folderId) {
    oneAtATime(async () => {
      const ids = [...selectedDecks];
      const results = await Promise.allSettled(ids.map((id) => updateDeck(id, { folder_id: folderId || null })));
      const kept = ids.filter((_, i) => results[i].status === 'rejected');
      if (kept.length) {
        setProblem(`${kept.length} of ${plural(ids.length, 'deck')} could not be moved. ${reason(results.find((r) => r.status === 'rejected').reason)}`);
        setSelectedDecks(new Set(kept));
        setShowMoveDropdown(false);
      } else {
        exitEditMode();
      }
      await Promise.all([loadDecks(), loadFolders()]);
    });
  }

  /** A change to the folders: one at a time, failures said. True when it worked. */
  async function changeFolders(change) {
    let done = false;
    await oneAtATime(async () => {
      try {
        await change();
        done = true;
      } catch (e) {
        setShowFolders(false);
        setProblem(`The folder was not changed. ${reason(e)}`);
      }
      await loadFolders();
    });
    return done;
  }

  const addFolder = (name) => changeFolders(async () => {
    await createFolder(name);
    setShowFolders(false);
  });
  const renameFolder = (id, name) => changeFolders(() => updateFolder(id, name));

  function removeFolder(id) {
    if (!confirm('Delete folder? Decks inside will become top-level.')) return;
    changeFolders(async () => {
      await deleteFolder(id);
      if (selectedFolder === id) setSelectedFolder(null);
      else await loadDecks(); // its decks have no folder now
    });
  }

  function chooseFolder(id) {
    setSelectedFolder(id);
    setShowFolders(false);
  }

  const today = useSummary(changes);
  const count = roundSize(today.summary);
  const folderName = selectedFolder ? folders.find(f => f.id === selectedFolder)?.name : 'All Decks';
  const allSelected = decks.length > 0 && selectedDecks.size === decks.length;
  const open = (deck) => (editMode ? toggleSelectDeck(deck.id) : navigate(`/decks/${deck.id}`));
  const manager = (
    <Folders
      folders={folders} selected={selectedFolder} onSelect={chooseFolder}
      onCreate={addFolder} onRename={renameFolder} onDelete={removeFolder}
    />
  );

  return (
    <div className="app cards-home">
      <TopNav />
      <main>
        <h1 className="sr">FlashCards</h1>
        <div className="split">
          <div className="split-side">
            <Today {...today} />
            <aside aria-label="Folders">{manager}</aside>
          </div>

          <div className="split-main">
            <nav className="folder-tabs" aria-label="Show a folder" data-testid="folder-tabs">
              <button type="button" aria-pressed={selectedFolder === null} onClick={() => setSelectedFolder(null)}>All</button>
              {folders.map((f) => (
                <button type="button" key={f.id} aria-pressed={selectedFolder === f.id} onClick={() => setSelectedFolder(f.id)} lang={langOf(f.name)}>{f.name}</button>
              ))}
              <button type="button" className="manage" onClick={() => setShowFolders(true)}>Folders</button>
            </nav>

            <div className="deck-head">
              <h2 lang={langOf(folderName)}>{folderName}</h2>
              {!editMode && (
                <div className="view-toggle">
                  {['list', 'grid'].map((view) => (
                    <button key={view} type="button" className="btn plain" title={`${view === 'list' ? 'List' : 'Grid'} view`} aria-label={`${view === 'list' ? 'List' : 'Grid'} view`} aria-pressed={viewMode === view} onClick={() => setView(view)}>
                      <svg viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[view]} /></svg>
                    </button>
                  ))}
                </div>
              )}
              {decks.length > 0 && !editMode && <button type="button" className="btn" onClick={enterEditMode}>Select</button>}
              {!editMode && <button type="button" className="btn" onClick={openNewDeck}>New deck</button>}
            </div>

            {editMode && (
              <div className="bulk" data-testid="bulk">
                <label className="check">
                  <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
                  {selectedDecks.size > 0 ? `${selectedDecks.size} selected` : 'Select all'}
                </label>
                {selectedDecks.size > 0 && (
                  <>
                    <div className="menu-holder">
                      <button type="button" className="btn" aria-expanded={showMoveDropdown} onClick={() => setShowMoveDropdown(!showMoveDropdown)}>Move to folder</button>
                      {showMoveDropdown && (
                        <div className="menu">
                          <button type="button" onClick={() => handleBulkMoveToFolder(null)}>No folder</button>
                          {folders.map(f => (
                            <button type="button" key={f.id} onClick={() => handleBulkMoveToFolder(f.id)} lang={langOf(f.name)}>{f.name}</button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button type="button" className="btn bad" onClick={handleBulkDelete}>Delete</button>
                  </>
                )}
                <button type="button" className="btn plain end" onClick={exitEditMode}>Cancel</button>
              </div>
            )}

            {(problem || (fresh && loaded.failed)) && (
              <p role="alert" className="line alert">
                <span>{problem || 'Could not load the decks.'}</span>
                {fresh && loaded.failed && <button type="button" className="btn" onClick={reload}>Retry</button>}
              </p>
            )}

            {loading ? (
              <p className="state">Loading…</p>
            ) : loaded.failed && !loaded.decks ? null : decks.length === 0 ? (
              <div className="state">
                <h2>No decks yet</h2>
                <p>A deck holds the cards you study.</p>
              </div>
            ) : (
              <div className={viewMode === 'grid' ? 'decks tiles' : 'decks'}>
                {sectionsOf(decks, folders, selectedFolder).map((section) => (
                  <section key={section.id ?? 'none'}>
                    <div className="sec deck-cols">
                      <h3 lang={langOf(section.name)}>{section.name}</h3>
                      <span aria-hidden="true">Due</span>
                      <span aria-hidden="true">New</span>
                      <span />
                    </div>
                    <ul>
                      {section.decks.map((deck) => (
                        <li key={deck.id} data-testid="deck" className={editMode && selectedDecks.has(deck.id) ? 'deck-cols deck chosen' : 'deck-cols deck'} onClick={() => open(deck)}>
                          <div className="deck-label">
                            {editMode && (
                              <label className="pick" onClick={(e) => e.stopPropagation()}>
                                <input type="checkbox" aria-label={`Select ${deck.name}`} checked={selectedDecks.has(deck.id)} onChange={() => toggleSelectDeck(deck.id)} />
                              </label>
                            )}
                            {/* The click is handled by the row. */}
                            <button type="button" className="deck-open">
                              <span className="deck-name" lang={langOf(deck.name)}>{deck.name}</span>
                              <span className="deck-sub" data-testid="card-count">{plural(deck.card_count, 'card')}</span>
                              {deck.description && <span className="deck-sub" title={deck.description} lang={langOf(deck.description)}>{deck.description}</span>}
                            </button>
                          </div>
                          <span className={deck.due_count ? 'deck-num num' : 'deck-num num none'}><span className="deck-tag">Due </span>{deck.due_count}</span>
                          <span className={deck.new_count ? 'deck-num num' : 'deck-num num none'}><span className="deck-tag">New </span>{deck.new_count}</span>
                          {!editMode ? (
                            <button type="button" className="deck-delete" title="Delete deck" aria-label="Delete deck" onClick={(e) => handleDeleteDeck(e, deck.id)}>
                              <TrashIcon />
                            </button>
                          ) : <span />}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>

      <div className="bar">
        {count > 0
          ? <Link className="go" to="/study">Study {plural(count, 'card')}</Link>
          : <button type="button" className="go" onClick={openNewDeck}>New deck</button>}
      </div>

      {showNewDeck && (
        <div className="scrim">
          <form className="sheet" onSubmit={handleCreateDeck} onKeyDown={(e) => { if (e.key === 'Escape') setShowNewDeck(false); }}>
            <div className="sheet-head"><h2>New deck</h2></div>
            <div className="fields">
              <input autoFocus className="input" aria-label="Deck name" placeholder="Deck name" value={newDeckName} onChange={(e) => setNewDeckName(e.target.value)} />
              <input className="input" aria-label="Description" placeholder="Description (optional)" value={newDeckDesc} onChange={(e) => setNewDeckDesc(e.target.value)} />
              {folders.length > 0 && (
                <select className="input" aria-label="Folder" value={newDeckFolder} onChange={(e) => setNewDeckFolder(e.target.value)}>
                  <option value="">No folder</option>
                  {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              )}
              {problem && <p role="alert" className="alert">{problem}</p>}
            </div>
            <div className="sheet-foot">
              <button type="button" className="btn" onClick={() => setShowNewDeck(false)}>Cancel</button>
              <button type="submit" className="btn go" disabled={busy}>Create</button>
            </div>
          </form>
        </div>
      )}

      {showFolders && (
        <div className="scrim" onKeyDown={(e) => { if (e.key === 'Escape') setShowFolders(false); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Folders">
            <div className="sheet-head">
              <h2>Folders</h2>
              <button type="button" className="btn plain" onClick={() => setShowFolders(false)}>Close</button>
            </div>
            {manager}
          </div>
        </div>
      )}

      {undo && (
        <div data-testid="undo" role="status" className="toast">
          <span>
            {undo.error || (undo.decks.length === 1 ? `Deleted ${undo.decks[0].name}` : `Deleted ${undo.decks.length} decks`)}
          </span>
          <button type="button" onClick={handleUndo} disabled={busy}>Undo</button>
          {undo.error && <button type="button" onClick={() => setUndo(null)} aria-label="Dismiss">×</button>}
        </div>
      )}
    </div>
  );
}
