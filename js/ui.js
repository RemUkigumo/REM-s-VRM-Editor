// Small building blocks for the panels. Moving a control calls `set` at once; letting go is one undo step.
export const $ = id => document.getElementById(id);
export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k !== null && k !== undefined && k !== false)); return e; };

export function slider(label, value, [min, max, step], unit, set) {
  const out = el('output', { textContent: unit(value) });
  const input = el('input', { type: 'range', min, max, step, oninput: () => { out.textContent = unit(+input.value); set(+input.value); } });
  input.value = value;
  return el('label', {}, `${label} `, out, input);
}
export function toggle(label, value, set, title) {
  const input = el('input', { type: 'checkbox', checked: value, oninput: () => set(input.checked) });
  return el('label', { className: 'switch' }, input, title ? el('b', { textContent: label }) : label);
}
export function choose(label, value, options, set) { // options: [[value, text]]
  const input = el('select', { oninput: () => set(input.value) }, ...options.map(([v, text]) => new Option(text, v, false, String(v) === String(value))));
  return el('label', { className: 'row' }, label, input);
}
export function colour(label, value, set) {
  const input = el('input', { type: 'color', value, oninput: () => set(input.value) });
  return el('label', { className: 'row' }, label, input);
}
export function chips(value, options, set, { columns = 4, className = '' } = {}) { // options: { value: text }
  const box = el('div', { className: `chips ${className}`, role: 'group' }, ...Object.entries(options).map(([v, text]) => {
    const b = el('button', { textContent: text, onclick: () => set(v) });
    b.dataset.value = v; b.setAttribute('aria-pressed', v === value);
    return b;
  }));
  box.style.setProperty('--columns', columns);
  return box;
}
export const button = (text, onclick, className = 'quiet wide') => el('button', { textContent: text, onclick, className });
const open = new Set(['Material', 'Colour']); // groups stay as the visitor left them
export function group(title, ...kids) {
  const box = el('details', { open: open.has(title), ontoggle: () => { if (box.open) open.add(title); else open.delete(title); } }, el('summary', { textContent: title }), ...kids);
  return box;
}
export const percent = v => `${Math.round(v * 100)}%`, secs = v => `${v} s`, cm = v => `${Math.round(v * 100)} cm`, whole = v => Math.round(v).toLocaleString('en');
