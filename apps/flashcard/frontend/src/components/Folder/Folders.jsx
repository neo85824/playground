import { useState } from 'react';
import { langOf } from '@shared/js/text.js';

/** The folders: show one, rename, delete, add. A column on wide screens, a panel on narrow ones. */
export default function Folders({ folders, selected, onSelect, onCreate, onRename, onDelete }) {
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState(null); // { id, name }

  const create = async (e) => {
    e.preventDefault();
    if (adding.trim() && await onCreate(adding.trim())) setAdding('');
  };
  const rename = async (e) => {
    e.preventDefault();
    if (editing.name.trim() && await onRename(editing.id, editing.name.trim())) setEditing(null);
  };

  return (
    <div className="folders" data-testid="folders">
      <button type="button" className="folder-name all" aria-pressed={selected === null} onClick={() => onSelect(null)}>All Decks</button>
      <ul>
        {folders.map((folder) => (
          <li key={folder.id} data-testid="folder">
            {editing?.id === folder.id ? (
              <form className="folder-edit" onSubmit={rename}>
                <input
                  autoFocus className="input" aria-label="Folder name" value={editing.name} lang={langOf(editing.name)}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }}
                />
                <button type="submit" className="btn go">Save</button>
                <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <button type="button" className="folder-name" aria-pressed={selected === folder.id} onClick={() => onSelect(folder.id)}>
                  <span lang={langOf(folder.name)}>{folder.name}</span>
                  <span className="folder-count num">{folder.deck_count}</span>
                </button>
                <button type="button" className="btn plain" onClick={() => setEditing({ id: folder.id, name: folder.name })}>Rename</button>
                <button type="button" className="btn plain bad" onClick={() => onDelete(folder.id)}>Delete</button>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="folder-new" onSubmit={create}>
        <input className="input" aria-label="New folder" placeholder="Folder name" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button type="submit" className="btn">Add folder</button>
      </form>
    </div>
  );
}
