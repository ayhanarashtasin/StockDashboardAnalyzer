// Searchable stock picker (ARIA 1.2 combobox with a listbox popup).
// Keyboard: type to filter, Up/Down/Home/End to move, Enter to choose, Esc to close.

import { h } from './dom.js';
import { compactMoney } from './format.js';

const MAX_RESULTS = 100;

function score(item, q) {
  const t = item.ticker.toLowerCase();
  const alt = item.yahooTicker?.toLowerCase();
  const sym = item.symbol.toLowerCase();
  const n = item.name.toLowerCase();
  if (t === q || alt === q || sym === q) return 0;
  if (t.startsWith(q) || alt?.startsWith(q) || sym.startsWith(q)) return 1;
  if (n.startsWith(q)) return 2;
  if (n.split(/\s+/).some((w) => w.startsWith(q))) return 3;
  if (t.includes(q) || alt?.includes(q) || sym.includes(q)) return 4;
  if (n.includes(q)) return 5;
  return -1;
}

export function createCombobox({ input, list, onSelect }) {
  let items = [];
  let exchange = 'all';
  let shown = [];
  let active = -1;
  let selected = null;
  let open = false;

  const label = (item) => `${item.ticker} — ${item.name}`;

  function filtered(query) {
    const pool = exchange === 'all' ? items : items.filter((i) => i.exchange === exchange);
    const q = query.trim().toLowerCase();
    if (!q) return pool.slice().sort((a, b) => b.marketCap - a.marketCap).slice(0, MAX_RESULTS);
    return pool
      .map((item) => ({ item, s: score(item, q) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s || b.item.marketCap - a.item.marketCap)
      .slice(0, MAX_RESULTS)
      .map((x) => x.item);
  }

  function render(query) {
    shown = filtered(query);
    list.replaceChildren(
      ...(shown.length
        ? shown.map((item, i) =>
            h('li', { id: `stock-opt-${i}`, role: 'option', 'aria-selected': 'false', 'data-i': i },
              h('span', { class: 't' }, item.ticker),
              h('span', { class: 'n' }, item.name),
              h('span', { class: 'm' }, `${item.exchange}${item.rank ? ` #${item.rank}` : ''} · ${compactMoney(item.marketCap, 'USD')}`)),
          )
        : [h('li', { class: 'empty', role: 'option', 'aria-disabled': 'true' }, 'No match in this list')]),
    );
    setActive(shown.length ? 0 : -1);
  }

  function setActive(i) {
    active = i;
    list.querySelectorAll('[aria-selected="true"]').forEach((el) => el.setAttribute('aria-selected', 'false'));
    const el = i >= 0 ? list.children[i] : null;
    if (el) {
      el.setAttribute('aria-selected', 'true');
      el.scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', el.id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function show() {
    if (open) return;
    open = true;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function hide() {
    open = false;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    input.value = selected ? label(selected) : '';
  }

  function choose(item) {
    selected = item;
    hide();
    onSelect(item);
  }

  input.addEventListener('focus', () => { input.select(); render(''); show(); });
  input.addEventListener('click', () => { if (!open) { render(''); show(); } });
  input.addEventListener('input', () => { show(); render(input.value); });
  input.addEventListener('blur', () => hide());
  input.addEventListener('keydown', (e) => {
    const last = shown.length - 1;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); if (!open) { render(input.value); show(); } else setActive(Math.min(active + 1, last)); break;
      case 'ArrowUp': e.preventDefault(); if (open) setActive(Math.max(active - 1, 0)); break;
      case 'Home': if (open) { e.preventDefault(); setActive(0); } break;
      case 'End': if (open) { e.preventDefault(); setActive(last); } break;
      case 'Enter': if (open && active >= 0) { e.preventDefault(); choose(shown[active]); } break;
      case 'Escape': if (open) { e.preventDefault(); hide(); input.select(); } break;
      default:
    }
  });
  // mousedown (not click) so the input keeps focus and blur does not close the list first
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const li = e.target.closest('li[data-i]');
    if (li) choose(shown[Number(li.dataset.i)]);
  });

  return {
    setItems(next) { items = next; input.disabled = false; input.placeholder = 'Search ticker or company…'; },
    setExchange(value) { exchange = value; if (open) render(input.value); },
    setValue(item) { selected = item; input.value = item ? label(item) : ''; },
    find: (symbol) => items.find((i) => i.symbol === symbol || i.yahooTicker?.toUpperCase() === symbol) ?? null,
    get count() { return exchange === 'all' ? items.length : items.filter((i) => i.exchange === exchange).length; },
  };
}
