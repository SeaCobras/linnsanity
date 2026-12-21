// theme.js — light/dark theme. Loaded from <head> on every page (blocking, tiny)
// so data-theme is set before first paint and there's no flash of the wrong
// theme. Light is the default; the choice is remembered in localStorage.
//
//   theme.get()        -> 'light' | 'dark'
//   theme.set('dark')  -> applies + saves + fires a 'themechange' event on window
//   theme.toggle()
//
// Canvas games listen for 'themechange' to re-read their colors from CSS.
(function () {
  var KEY = 'theme';
  var root = document.documentElement;

  function read() {
    try {
      return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
    } catch (e) {
      return 'light'; // storage blocked: still works, just not remembered
    }
  }

  function apply(t) {
    root.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#000000' : '#ffffff');
  }

  function announce(t) {
    window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  }

  var theme = {
    get: function () {
      return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    },
    set: function (t) {
      t = t === 'dark' ? 'dark' : 'light';
      apply(t);
      try { localStorage.setItem(KEY, t); } catch (e) { /* not saved; fine */ }
      announce(t);
    },
    toggle: function () {
      theme.set(theme.get() === 'dark' ? 'light' : 'dark');
    },
  };

  apply(read());
  window.theme = theme;

  // Keep other open tabs in step.
  window.addEventListener('storage', function (e) {
    if (e.key !== KEY) return;
    var t = e.newValue === 'dark' ? 'dark' : 'light';
    apply(t);
    announce(t);
  });
})();
