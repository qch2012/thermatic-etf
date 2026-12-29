// Top-bar links act as tabs: one section at a time, Momentum by default. The URL hash keeps the tab on reload and Back.
// "#charts/NVDA" is the Charts tab showing NVDA (charts.js).
const TABS = ['trend', 'charts', 'perf', 'help'];

function showTab() {
  const name = location.hash.slice(1).split('/')[0], current = TABS.includes(name) ? name : 'trend';
  for (const id of TABS) document.getElementById(id).hidden = id !== current;
  for (const link of document.querySelectorAll('.topbar nav a')) {
    if (link.hash === `#${current}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  scrollTo(0, 0);
}

addEventListener('hashchange', showTab);
showTab();
