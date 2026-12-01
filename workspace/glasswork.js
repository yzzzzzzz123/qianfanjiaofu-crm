import { isLensSupported, liquidGlass } from './lens.js';

const narrow = matchMedia('(max-width: 820px)');
const solid = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
const surfaces = [
  '#auth-root:not([hidden]) .auth-panel',
  '#navigation .nav-link[aria-current="page"]',
  '.hours-page-title .hour-entry, .ov-page-head .rec-primary, .rec-page > .rec-head .rec-primary',
  'dialog.finder[open]', 'dialog.rec-dialog[open]', 'dialog.plan-original[open]',
  '.plan-more[open] > div', '.offline-menu[open] > div',
  '#feedback:not([hidden])', '.wc-tooltip:not([hidden])', '.skip:focus'
];
const mobile = [
  '#frame:not([hidden]):not(.nav-open) #mobile-nav',
  '#frame.nav-open:not([hidden]) #rail'
];
const mounted = new Map();
let frame = 0;

function syncGlass() {
  frame = 0;
  const shown = new Set(document.querySelectorAll((narrow.matches ? surfaces.concat(mobile) : surfaces).join(',')));
  const refract = !solid.matches && isLensSupported();
  for (const [el, lens] of mounted) {
    if (shown.has(el) && Boolean(lens) === refract) continue;
    lens?.destroy();
    delete el.dataset.glasswork;
    delete el.dataset.kind;
    mounted.delete(el);
  }
  for (const el of shown) {
    if (mounted.has(el)) continue;
    el.dataset.glasswork = '';
    el.dataset.kind = el.matches('#feedback, .wc-tooltip, #rail, #navigation .nav-link') ? 'dark' : 'light';
    mounted.set(el, refract ? liquidGlass(el, { rim: 40, edge: 1.1, power: 2.6, dispersion: 0.15 }) : null);
  }
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(syncGlass);
}

// The CRM replaces panels as routes change. The lens owns SVG nodes and styles;
// observing only HTML insertions and visibility changes avoids watching its own drawing.
new MutationObserver(records => {
  if (records.some(record => {
    if (record.type === 'attributes') return record.attributeName !== 'class' || record.target.id === 'frame';
    return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof HTMLElement);
  })) schedule();
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'open', 'hidden'] });
const skip = document.querySelector('.skip');
skip.addEventListener('focus', schedule);
skip.addEventListener('blur', schedule);
narrow.addEventListener('change', schedule);
solid.addEventListener('change', schedule);
syncGlass();
