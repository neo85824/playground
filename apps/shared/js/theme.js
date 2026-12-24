/*
 * Dark or light, one choice for the portal, reminders and flashcards. A plain script for <head>, so that the
 * page never flashes in the wrong colours; it also adds the Chinese and Japanese font rules without making
 * the first paint wait for them.
 *
 * Dark unless light was chosen. The flashcard app used to write localStorage.theme on every visit, so a stored
 * "light" is only a choice when `theme-chosen` says so; a stored "dark" was always one, and dark is the default.
 */
(function () {
  var KEY = 'theme';
  var CHOSEN = 'theme-chosen';
  var root = document.documentElement;

  function stored() {
    try {
      return localStorage.getItem(CHOSEN) && localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
    } catch (e) {
      return 'dark';
    }
  }

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f6f6f3' : '#101214');
    window.dispatchEvent(new CustomEvent('themechange', { detail: theme }));
  }

  function set(theme) {
    try {
      localStorage.setItem(KEY, theme);
      localStorage.setItem(CHOSEN, '1');
    } catch (e) { /* not kept, but shown */ }
    apply(theme);
  }

  window.playgroundTheme = {
    get: function () { return root.getAttribute('data-theme') || 'dark'; },
    set: set,
    toggle: function () { set(this.get() === 'light' ? 'dark' : 'light'); },
  };

  apply(stored());
  // Changed in another tab.
  window.addEventListener('storage', function (e) {
    if (e.key === KEY || e.key === CHOSEN || e.key === null) apply(stored());
  });

  var cjk = document.createElement('link');
  cjk.rel = 'stylesheet';
  cjk.href = '/shared/fonts-cjk.css';
  document.head.appendChild(cjk);
})();
