'use strict';
// Runs before the stylesheets; auto mode never writes to storage.
(() => {
  const key = 'krug-theme'; // Keep the preference of an existing Pulse user.
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const valid = value => value === 'light' || value === 'dark';
  function stored() { try { return localStorage.getItem(key); } catch { return null; } }
  let manual = stored();
  function apply() {
    const theme = valid(manual) ? manual : system.matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#0D0A1F' : '#F3F0FB';
    window.dispatchEvent(new CustomEvent('pulse:theme', {detail: theme}));
  }
  window.pulseTheme = {
    toggle() { manual = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; try { localStorage.setItem(key, manual); } catch {} apply(); }
  };
  system.addEventListener('change', apply);
  window.addEventListener('storage', e => { if (e.key === key || e.key === null) { manual = stored(); apply(); } });
  apply();
})();
