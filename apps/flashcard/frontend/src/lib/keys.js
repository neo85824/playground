/** Whether a page-wide shortcut should leave this key press to the browser. */
export function notAShortcut(e) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return true;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return true;
  // Space and Enter press whatever has the focus, the card included.
  return (e.key === ' ' || e.key === 'Enter') && Boolean(e.target.closest?.('button, a, [role="button"]'));
}
