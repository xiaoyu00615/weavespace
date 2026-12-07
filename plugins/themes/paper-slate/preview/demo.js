const root = document.documentElement;
const themeControls = [...document.querySelectorAll('[data-theme-choice]')];

for (const button of themeControls) {
  button.addEventListener('click', () => {
    const key = button.dataset.themeChoice;
    if (key === 'default') root.removeAttribute('data-ws-theme');
    else root.setAttribute('data-ws-theme', key);
    for (const item of themeControls) item.setAttribute('aria-pressed', String(item === button));
  });
}

const panes = [...document.querySelectorAll('[data-pane]')];
function choosePane(active) {
  for (const pane of panes) {
    const button = pane.querySelector('.pane-title');
    pane.classList.toggle('current', pane === active);
    if (pane === active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}
for (const pane of panes) {
  pane.addEventListener('pointerdown', () => choosePane(pane));
  pane.addEventListener('focusin', () => choosePane(pane));
  pane.querySelector('.pane-title').addEventListener('click', () => choosePane(pane));
}
