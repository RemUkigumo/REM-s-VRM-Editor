// A short tour for the first visit. It points at the real buttons.
import { $, button, el } from './ui.js';

const STEPS = [
  ['#openBtn', null, 'Open your avatar', 'Drop in a .vrm avatar or a .glb object. It stays on your device, nothing is uploaded.'],
  ['[data-tab=face]', 'face', 'Bring the face to life', 'Blinks, smiles and winks run by themselves. Drag the blocks on the timeline to move them.'],
  ['[data-tab=look]', 'look', 'Change how it looks', 'Tap anything in 3D, then pick a colour, a material, a glow or a moving pattern. With Sticker you put your own picture on it.'],
  ['[data-tab=objects]', 'objects', 'Add things', 'Attach wings, pets or props here. Extras has seasons, snow and softer hair, and Music adds a song that lights can follow.'],
  ['#exportBtn', null, 'Take it to MEs', 'Export saves a new file with everything inside. Your original stays as it was.'],
];
export function setupHelp(setTab) {
  const card = $('help');
  let at = 0, target = null;
  const remember = () => { try { localStorage.setItem('rem-editor-tour', 'seen'); } catch { /* private windows */ } };
  const close = () => { card.hidden = true; target?.classList.remove('pointed'); target = null; remember(); };
  const show = i => {
    at = i;
    const [where, tab, title, text] = STEPS[i], world = document.body.classList.contains('world');
    if (tab && !(world && tab === 'objects')) setTab(tab);
    target?.classList.remove('pointed');
    target = document.querySelector(where); target.classList.add('pointed');
    card.replaceChildren(el('span', { textContent: `${i + 1} of ${STEPS.length}` }), el('h2', { textContent: title }), el('p', { textContent: text }),
      el('div', {}, button('Skip', close, 'quiet'), ...(i ? [button('Back', () => show(i - 1), 'quiet')] : []), button(i === STEPS.length - 1 ? 'Done' : 'Next', () => i === STEPS.length - 1 ? close() : show(i + 1), 'main')));
    card.hidden = false;
    place();
  };
  const place = () => {
    if (card.hidden || !target) return;
    const r = target.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, below = r.bottom + h + 20 < innerHeight;
    card.style.left = `${Math.min(innerWidth - w - 12, Math.max(12, r.left + r.width / 2 - w / 2))}px`;
    card.style.top = `${below ? r.bottom + 12 : Math.max(12, r.top - h - 12)}px`;
  };
  addEventListener('resize', place);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden) close(); });
  for (const b of document.querySelectorAll('[data-help]')) b.onclick = () => show(0);
  let seen = false;
  try { seen = !!localStorage.getItem('rem-editor-tour'); } catch { seen = true; }
  if (!seen) document.fonts.ready.then(() => show(at));
}
