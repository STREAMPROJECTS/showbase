
(() => {
  const root = document.documentElement;
  function mode(value) {
    root.dataset.mode = value === 'light' ? 'light' : 'dark';
    const button = document.getElementById('modeSwitch');
    if (button) {
      const dark = root.dataset.mode === 'dark';
      button.setAttribute('aria-pressed', String(dark));
      button.title = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
    }
  }
  mode('dark');
  try { mode(localStorage.getItem('lotomal-mode')); } catch (_) {}
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('modeSwitch');
    if (!button) return;
    mode(root.dataset.mode);
    button.onclick = () => {
      mode(root.dataset.mode === 'dark' ? 'light' : 'dark');
      try { localStorage.setItem('lotomal-mode', root.dataset.mode); } catch (_) {}
    };
  });
  addEventListener('storage', e => { if (e.key === 'lotomal-mode') mode(e.newValue); });
  const known = new Set(['paper', 'broadcast', 'spruce', 'midnight']);
  function apply(theme) {
    if (!known.has(theme)) return;
    root.dataset.theme = theme;
    try { localStorage.setItem('lotomal-theme', theme); } catch (_) {}
    document.dispatchEvent(new CustomEvent('appearancechange', { detail: theme }));
  }
  try { apply(localStorage.getItem('lotomal-theme')); } catch (_) {}
  async function refresh() {
    try {
      const response = await window.labFetch('/api/appearance');
      if (response.ok) apply((await response.json()).theme);
    } catch { /* A disconnected window keeps its current theme. */ }
  }
  refresh();
  const timer = setInterval(refresh, 2000);
  addEventListener('pagehide', () => clearInterval(timer), {once:true});
})();
