// Accessible sortable table header & DOM row reorder (Modern Web Guidance pattern).
// Uses <button type="button"> inside <th scope="col">, aria-sort on <th> only,
// Intl.Collator for strings, numeric data-value for numbers, and moveBefore/appendChild.

import { h } from './dom.js';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SVG_NS = 'http://www.w3.org/2000/svg';

function sortIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'sort-icon');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M3 4.5 6 7.5 9 4.5"/>';
  return svg;
}

function reorderRows(tbody, rows) {
  if (rows.every((row, i) => tbody.rows[i] === row)) return;
  const active = document.activeElement;
  const move = typeof tbody.moveBefore === 'function'
    ? (r) => tbody.moveBefore(r, null)
    : (r) => tbody.appendChild(r);
  for (const row of rows) move(row);
  if (active !== document.activeElement && tbody.contains(active)) active.focus({ preventScroll: true });
}

export function sortTable(table, colIndex, direction, statusEl) {
  const headers = table.tHead.rows[0].cells;
  const th = headers[colIndex];
  const type = th.dataset.type;
  for (const header of headers) header.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', direction);

  const tbody = table.tBodies[0];
  const factor = direction === 'ascending' ? 1 : -1;
  const keyed = [...tbody.rows].map((row) => {
    const cell = row.cells[colIndex];
    const raw = cell?.dataset.value ?? cell?.textContent.trim() ?? '';
    const numVal = type === 'number' ? Number(raw) : NaN;
    const missing = type === 'number' ? raw === '' || !Number.isFinite(numVal) : raw === '' || raw === '—';
    return { row, raw, numVal, missing };
  });

  keyed.sort((a, b) => {
    if (a.missing && b.missing) return 0;
    if (a.missing) return 1;
    if (b.missing) return -1;
    return factor * (type === 'number' ? a.numVal - b.numVal : collator.compare(a.raw, b.raw));
  });

  reorderRows(tbody, keyed.map((k) => k.row));
  if (statusEl) statusEl.textContent = `Sorted by ${th.textContent.trim()}, ${direction}, ${keyed.length} rows`;
}

/**
 * Render sortable <thead> and bind click handler once per table.
 * @param {HTMLTableElement} table
 * @param {Array<{ label: string, type?: 'number'|'text', sortable?: boolean }>} columns
 * @param {{ defaultCol?: number, defaultDir?: 'ascending'|'descending', statusEl?: HTMLElement, onSort?: Function }} [opts]
 */
export function initSortableHead(table, columns, { defaultCol = -1, defaultDir = 'descending', statusEl, onSort } = {}) {
  const tr = h(
    'tr',
    {},
    columns.map((col, idx) => {
      const attrs = { scope: 'col', 'data-type': col.type ?? 'number' };
      if (idx === defaultCol) attrs['aria-sort'] = defaultDir;
      if (col.sortable === false) return h('th', attrs, col.label);
      return h(
        'th',
        attrs,
        h('button', { type: 'button', 'aria-description': 'Sortable' }, col.label, sortIcon()),
      );
    }),
  );
  table.tHead.replaceChildren(tr);

  if (table.dataset.sortBound) return;
  table.dataset.sortBound = '1';

  table.tHead.addEventListener('click', (e) => {
    const button = e.target.closest('th button');
    if (!button) return;
    const th = button.closest('th');
    const current = th.getAttribute('aria-sort');
    const nextDir = current === 'descending' ? 'ascending' : 'descending';
    sortTable(table, th.cellIndex, nextDir, statusEl);
    onSort?.(th.cellIndex, nextDir);
  });
}
