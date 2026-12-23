import { h, icon, download } from './js/dom.js';
import { pct, signedPct, signedPts, tone, money, compactMoney, compactNum, ratio, unixDate, monthYear } from './js/format.js';
import { createCombobox } from './js/combobox.js';
import { initTheme, getTokens } from './js/theme.js';
import { createTabs } from './js/tabs.js';
import { initSortableHead, sortTable } from './js/table-sort.js';
import {
  seriesPalette,
  renderYearly,
  renderMoving,
  renderAllTime,
  renderQuarterly as drawQuarterlyChart,
  renderDonut,
  renderCapitalStructure,
  renderPerformance,
  renderConversion,
  renderValuationRatios,
  renderDebtCoverage,
  renderFinancialPosition,
  renderEarningsEstimates,
  renderDividendHistory,
  destroyChart,
} from './js/charts.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_SYMBOL = 'NASDAQ:AAPL';
const POPULAR_SYMBOLS = ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NASDAQ:NVDA', 'NASDAQ:GOOG', 'NASDAQ:AMZN', 'NASDAQ:META', 'NYSE:BRK.B', 'NYSE:JPM'];
const PROFIT_LABEL = { eps: 'EPS', netIncome: 'Net income' };
const PROFIT_WORD = { eps: 'EPS', netIncome: 'net income' };
const WORD = { cheap: 'Cheap', overhyped: 'Over-hyped', fair: 'In line', inconclusive: 'Inconclusive', none: 'Not enough history' };

const prefs = { exchange: 'all', profit: 'eps', price: 'price', finPeriod: 'annual', earnPeriod: 'annual' };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem('stock-analyzer-prefs') ?? '{}'));
} catch { /* ignore */ }
const savePrefs = () => { try { localStorage.setItem('stock-analyzer-prefs', JSON.stringify(prefs)); } catch { /* ignore */ } };

let universe = [];
let data = null; // payload for selected stock
let loadToken = 0;
let controller = null;
let quoteSource = null;
let liveState = 'off';

/* ---------------------------------------------------------------- live SSE */

function stopLiveStream() {
  if (quoteSource) {
    quoteSource.close();
    quoteSource = null;
  }
  liveState = 'off';
}

function startLiveStream(symbol, token) {
  stopLiveStream();
  if (typeof EventSource !== 'function') return;
  liveState = 'connecting';
  const es = new EventSource(`/api/stream?s=${encodeURIComponent(symbol)}`);
  quoteSource = es;

  es.onmessage = (ev) => {
    if (token !== loadToken || !data || data.symbol !== symbol) {
      es.close();
      return;
    }
    let quote;
    try { quote = JSON.parse(ev.data); } catch { return; }
    if (typeof quote?.price !== 'number') return;
    liveState = 'live';
    data.price = quote.price;
    data.live = quote;
    if (quote.marketCap != null) data.marketCap = quote.marketCap;
    else if (data._shares != null) data.marketCap = data._shares * quote.price;
    if (data.epsTtm > 0 && !data.currencyMismatch) data.pe = quote.price / data.epsTtm;
    renderHeaderTicker();
    const currentPrice = $('alltime-current-price');
    if (currentPrice) currentPrice.textContent = money(data.price, data.currency);
    renderTiles();
    renderFooter();
  };

  es.onerror = () => {
    if (token !== loadToken || quoteSource !== es) return;
    liveState = es.readyState === EventSource.CLOSED ? 'off' : 'reconnecting';
    renderTiles();
  };
}

/* ---------------------------------------------------------------- status */

function setStatus(kind, message, retry) {
  const el = $('status');
  el.className = `status${kind === 'error' ? ' error' : ''}`;
  el.replaceChildren();
  if (!message) return;
  if (kind === 'loading') el.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }));
  el.append(message);
  if (retry) el.append(h('button', { type: 'button', class: 'btn', onclick: retry }, 'Try again'));
}

async function getJson(url, signal) {
  const res = await fetch(url, { signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

/* ---------------------------------------------------------------- tabs & picker */

const tablist = $('main-tablist');
const tabs = createTabs(tablist, (panelId) => {
  $('dashboard').classList.toggle('tab-inactive', panelId === 'panel-screener');
  if (panelId === 'panel-screener') {
    loadScreenerHistory();
    if (matchMedia('(max-width: 680px)').matches) {
      const topH = document.querySelector('.top').offsetHeight;
      const tabsTop = tablist.getBoundingClientRect().top - topH - 8;
      const cardTop = screenerTable.closest('.card').getBoundingClientRect().top - topH - 8;
      let scrollBy = tabsTop;
      if (!tablist.querySelector(':focus-visible')) {
        const tableTop = screenerTable.parentElement.getBoundingClientRect().top;
        const firstRow = screenerTable.tBodies[0].rows[0];
        const previewBottom = tableTop + screenerTable.tHead.offsetHeight + (firstRow?.offsetHeight ?? 0);
        scrollBy = Math.min(cardTop, Math.max(tabsTop, previewBottom - window.innerHeight + 16));
      }
      window.scrollTo({ top: window.scrollY + scrollBy, behavior: 'instant' });
    }
  }
  if (!data) return;
  // Render charts after panel becomes visible so Chart.js measures real layout dimensions.
  requestAnimationFrame(() => renderActivePanel(panelId));
});

const combo = createCombobox({
  input: $('stock-input'),
  list: $('stock-list'),
  onSelect: (item) => {
    selectSymbol(item.symbol);
    if (tabs.current === 'panel-screener') tabs.select('panel-overview');
  },
});

function renderQuickPicks() {
  const available = POPULAR_SYMBOLS.map((sym) => universe.find((u) => u.symbol === sym)).filter(Boolean);
  $('quick-picks').replaceChildren(
    ...available.map((item) =>
      h(
        'button',
        {
          type: 'button',
          class: 'quick-btn',
          'aria-pressed': String(data?.symbol === item.symbol),
          onclick: () => {
            selectSymbol(item.symbol);
            if (tabs.current === 'panel-screener') tabs.select('panel-overview');
          },
        },
        item.ticker,
      ),
    ),
  );
}

async function loadUniverse() {
  setStatus('loading', 'Loading stocks…');
  try {
    const u = await getJson('/api/universe');
    universe = [...u.nasdaq, ...u.nyse, ...(u.pinned ?? []), ...u.thematic].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0));
    combo.setItems(universe);
    combo.setExchange(prefs.exchange);
    $('screener-exchange').value = prefs.exchange;
    $('screener-count').textContent = String(universe.length);
    $('screener-count').hidden = false;
    $('screener-themes-status').hidden = !u.themesUnavailable;
    populateScreenerSectors();
    renderScreenerTable();
    if (tabs.current === 'panel-screener') loadScreenerHistory();
    renderQuickPicks();

    const wanted = decodeURIComponent(location.hash.slice(1)).toUpperCase();
    const first = combo.find(wanted) ?? combo.find(DEFAULT_SYMBOL) ?? universe[0];
    if (first) selectSymbol(first.symbol);
    else setStatus('', '');
  } catch (err) {
    setStatus('error', `Could not load stock lists: ${err.message}`, loadUniverse);
  }
}

async function selectSymbol(symbol) {
  const item = combo.find(symbol);
  if (item) combo.setValue(item);
  history.replaceState(null, '', `#${encodeURIComponent(symbol)}`);

  stopLiveStream();
  controller?.abort();
  controller = new AbortController();
  const token = ++loadToken;
  $('dashboard').classList.add('loading');
  setStatus('loading', `Loading fundamentals and history for ${symbol}…`);
  try {
    const payload = await getJson(`/api/stock?s=${encodeURIComponent(symbol)}`, controller.signal);
    if (token !== loadToken) return;
    payload._shares = payload.marketCap != null && payload.price > 0 ? payload.marketCap / payload.price : null;
    data = payload;
    setStatus('', '');
    $('dashboard').hidden = false;
    $('dashboard').classList.remove('loading');
    renderQuickPicks();
    renderAll();
    startLiveStream(symbol, token);
  } catch (err) {
    if (err.name === 'AbortError' || token !== loadToken) return;
    $('dashboard').classList.remove('loading');
    setStatus('error', `Could not load ${symbol}: ${err.message}`, () => selectSymbol(symbol));
  }
}

/* ---------------------------------------------------------------- helpers */

function currentValuation() {
  return data.valuation[prefs.profit][prefs.price];
}

function legendKey(kind, color, text) {
  return h('span', { class: 'key' }, h('span', { class: kind === 'line' ? 'ln' : 'sw', style: `--c:${color}` }), text);
}

function clipNote(el, clipped) {
  el.hidden = !clipped;
  if (clipped) el.textContent = 'Axis is capped at +300% / −150% so one extreme year does not flatten the rest; hover for exact values.';
}

function delta(cur, prev, suffix) {
  if (!(cur != null && prev != null && prev > 0)) return null;
  const g = cur / prev - 1;
  return h('div', { class: 'delta' }, h('span', { class: g >= 0 ? 'up' : 'down' }, `${g >= 0 ? '▲' : '▼'} ${pct(Math.abs(g))}`), ` ${suffix}`);
}

function renderHeaderTicker() {
  const wrap = $('header-ticker');
  if (!data) { wrap.hidden = true; return; }
  wrap.hidden = false;
  $('ht-sym').textContent = data.ticker;
  $('ht-price').textContent = money(data.price, data.currency);
  const chg = $('ht-chg');
  if (data.live?.changePct != null) {
    chg.textContent = signedPct(data.live.changePct / 100, 2);
    chg.className = `ht-chg ${data.live.changePct >= 0 ? 'up' : 'down'}`;
  } else {
    chg.textContent = '';
    chg.className = 'ht-chg';
  }
}

function renderFooter() {
  if (!data) return;
  const stale = data.stale ? ` Showing cached data because the last refresh failed (${data.staleReason}).` : '';
  const live = data.live?.time ? ` Live quote ${new Date(data.live.time * 1000).toLocaleTimeString()}.` : '';
  $('fetched-at').textContent = `Fundamentals fetched ${new Date(data.fetchedAt).toLocaleString()}.${live}${stale}`;
}

/* ---------------------------------------------------------------- render orchestrator */

function renderAll() {
  if (!data) return;
  const val = currentValuation();
  renderHeaderTicker();
  renderVerdict(val);
  renderTiles();
  renderProfile();
  renderAnnualTable(val);
  renderQuarterlyTable();
  renderScreenerHighlight();
  renderFooter();
  renderActivePanel(tabs.current);
}

function renderActivePanel(panelId) {
  if (!data) return;
  const val = currentValuation();
  if (panelId === 'panel-overview') renderOverviewCharts(val);
  else if (panelId === 'panel-financials') renderFinancialsTab();
  else if (panelId === 'panel-earnings') renderEarningsDividendsTab();
  else if (panelId === 'panel-statements') renderQuarterlyChartOnly();
}

/* ---------------------------------------------------------------- TAB 1: OVERVIEW */

function verdictState(hl) {
  return hl.status === 'confirmed' ? hl.verdict : hl.status;
}

function renderVerdict(val) {
  const hl = val.headline;
  const state = verdictState(hl);
  const priceWord = prefs.price === 'total' ? 'total return' : 'price gain';

  let lead;
  if (state === 'cheap') lead = `Over the last ${hl.pairs} years the stock grew more slowly than the company’s ${PROFIT_WORD[prefs.profit]}.`;
  else if (state === 'overhyped') lead = `Over the last ${hl.pairs} years the stock grew faster than the company’s ${PROFIT_WORD[prefs.profit]}.`;
  else if (state === 'fair') lead = 'Stock gains and profit growth are level.';
  else if (state === 'inconclusive') {
    lead = hl.dominated
      ? `The 10-year rule says “${WORD[hl.verdict]}”, but one unusual year drives that average, so it can’t be trusted.`
      : `The 10-year rule says “${WORD[hl.verdict]}”, but the median and CAGR cross-checks both disagree.`;
  } else lead = hl.reasons[0] ?? 'There is not enough financial and price history to compare.';

  const explain = hl.verdict
    ? `Average yearly ${priceWord} ${pct(hl.meanStock)} vs average yearly ${PROFIT_WORD[prefs.profit]} growth ${pct(hl.meanProfit)}: a gap of ${signedPts(hl.gap)}. ` +
      `The window ends at the fiscal year that closed ${monthYear(hl.asOf)}; the share price has moved ${signedPct(hl.sinceFyEnd)} since.`
    : '';

  const chips = [];
  if (hl.verdict) for (const r of hl.reasons) chips.push(h('span', { class: `chip${hl.lowConfidence ? ' warn' : ''}` }, r));
  if (data.currencyMismatch) chips.push(h('span', { class: 'chip warn' }, `Reports in ${data.fundamentalCurrency}, trades in ${data.currency}: growth rates include currency drift.`));
  for (const w of data.warnings) chips.push(h('span', { class: 'chip warn' }, w));

  const signalRow = (title, sub, stockV, profitV, verdict) =>
    h('div', { class: 'check' },
      h('div', { class: 'k' }, title, h('small', {}, sub)),
      verdict
        ? h('div', { class: `v ${verdict}` }, icon(verdict === 'cheap' ? 'cheap' : 'overhyped'), WORD[verdict])
        : h('div', { class: 'v na' }, 'n/a'),
      h('div', { class: 'nums' }, `Stock ${pct(stockV)} vs ${PROFIT_WORD[prefs.profit]} ${pct(profitV)}`));

  const checks = h('div', { class: 'checks' },
    h('h3', {}, 'Same test, three ways'),
    signalRow('10-year average', 'Mean of the yearly rates', hl.meanStock, hl.meanProfit, hl.signals.mean),
    signalRow('Median', 'Typical year, ignores outliers', hl.medianStock, hl.medianProfit, hl.signals.median),
    signalRow(hl.cagr ? `${hl.cagr.years}-year CAGR` : 'CAGR', 'Compound growth, endpoints only', hl.cagr?.stock, hl.cagr?.profit, hl.signals.cagr));

  const el = $('verdict');
  el.dataset.state = state;
  el.replaceChildren(
    h('div', {},
      h('div', { class: 'who' }, h('strong', { id: 'verdict-title' }, `${data.ticker} · ${data.name}`),
        h('span', {}, [data.exchange, data.sector].filter(Boolean).join(' · '))),
      h('div', { class: 'hero' }, icon(state === 'cheap' ? 'cheap' : state === 'overhyped' ? 'overhyped' : state === 'inconclusive' ? 'inconclusive' : 'none'),
        h('div', { class: 'word' }, WORD[state])),
      h('p', { class: 'lead' }, lead),
      Boolean(explain) && h('p', { class: 'explain' }, explain),
      chips.length > 0 && h('div', { class: 'chips' }, chips)),
    checks);
}

function renderTiles() {
  const cur = data.currency;
  const fcur = data.fundamentalCurrency ?? cur;
  const a0 = data.annual[0] ?? {};
  const a1 = data.annual[1] ?? {};
  const val = currentValuation();
  const fyPrice = val.rows[0]?.price;
  const sinceFyEnd = prefs.price === 'price' && data.price != null && fyPrice > 0 ? data.price / fyPrice - 1 : val.headline.sinceFyEnd;

  const liveBadge = liveState === 'live'
    ? h('span', { class: 'live-badge live' }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), 'Live')
    : liveState === 'reconnecting'
      ? h('span', { class: 'live-badge reconnecting' }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), 'Reconnecting')
      : null;

  const liveDay = data.live && data.live.change != null && data.live.changePct != null
    ? h('div', { class: 'delta' },
        h('span', { class: data.live.change >= 0 ? 'up' : 'down' },
          `${data.live.change >= 0 ? '▲' : '▼'} ${money(Math.abs(data.live.change), cur)} (${signedPct(data.live.changePct / 100, 2)})`),
        ' today')
    : null;

  const perfCell = (label, r) => h('div', {}, h('b', { class: tone(r) === 'pos' ? 'up' : tone(r) === 'neg' ? 'down' : '' }, signedPct(r, 0)), h('span', {}, label));
  const perfRow = (y1, y5, y10) => h('div', { class: 'perf' }, perfCell('1Y', y1), perfCell('5Y', y5), perfCell('10Y', y10));
  const toRatio = (v) => (v == null ? null : v / 100);
  const niPerf = data.netIncomePerf ?? {};
  const tile = (label, value, ...subs) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), ...subs);

  $('tiles').replaceChildren(
    tile(['Share price', liveBadge], money(data.price, cur), liveDay,
      h('div', { class: 'delta' }, `${signedPct(sinceFyEnd)} since FY${a0.year ?? ''}`)),
    tile('Market cap', compactMoney(data.marketCap, cur), h('div', { class: 'delta' }, data.industry ?? '')),
    tile('P/E (TTM)', data.pe != null ? ratio(data.pe, 'x', 1) : 'n/a',
      h('div', { class: 'delta' }, [data.epsTtm != null ? `EPS ${money(data.epsTtm, fcur)}` : 'No positive EPS', data.ps != null ? `P/S ${ratio(data.ps, 'x', 1)}` : null].filter(Boolean).join(' · '))),
    tile(`Net margin (FY${a0.year ?? ''})`, a0.netIncome != null && a0.revenue > 0 ? pct(a0.netIncome / a0.revenue) : 'n/a',
      h('div', { class: 'delta' }, a1.netIncome != null && a1.revenue > 0 ? `${pct(a1.netIncome / a1.revenue)} prior year` : '')),
    tile(`Revenue (FY${a0.year ?? ''})`, compactMoney(a0.revenue, fcur), delta(a0.revenue, a1.revenue, 'YoY')),
    tile(`Net income (FY${a0.year ?? ''})`, compactMoney(a0.netIncome, fcur), delta(a0.netIncome, a1.netIncome, 'YoY')),
    tile(`Free cash flow (FY${a0.year ?? ''})`, compactMoney(a0.fcf, fcur), delta(a0.fcf, a1.fcf, 'YoY')),
    h('div', { class: 'tile tile-perf' },
      h('div', { class: 'label' }, 'Price performance'),
      perfRow(toRatio(data.perf.y1), toRatio(data.perf.y5), toRatio(data.perf.y10)),
      h('div', { class: 'perf-sub' },
        h('div', { class: 'label' }, `Net profit (to FY${a0.year ?? ''})`),
        perfRow(niPerf.y1, niPerf.y5, niPerf.y10))),
  );
}

function renderOverviewCharts(val) {
  const t = getTokens();
  const profit = PROFIT_LABEL[prefs.profit];
  const stockWord = prefs.price === 'total' ? 'Total return' : 'Stock gain';

  $('yearly-sub').textContent = `Fiscal year-end to year-end. Profit measure: ${PROFIT_WORD[prefs.profit]}.`;
  $('yearly-legend').replaceChildren(legendKey('bar', t.stock, stockWord), legendKey('bar', t.profit, `${profit} growth`));
  const yearly = renderYearly($('yearly-chart'), val.rows, t, { profitLabel: profit });
  clipNote($('yearly-note'), yearly.clipped);

  $('moving-legend').replaceChildren(legendKey('line', t.profit, `${profit} growth, 10-yr avg`), legendKey('line', t.stock, `${stockWord}, 10-yr avg`));
  const movingBox = $('moving-chart').parentElement;
  const hasMoving = val.movingAvg.length > 0;
  movingBox.hidden = !hasMoving;
  if (hasMoving) {
    const moving = renderMoving($('moving-chart'), val.movingAvg, val.rows, t, { profitLabel: profit });
    clipNote($('moving-note'), moving.clipped);
  } else {
    destroyChart('moving-chart');
    $('moving-note').hidden = false;
    $('moving-note').textContent = 'A 10-year moving average needs about ten comparable fiscal years; this company does not have enough history yet.';
  }

  renderAllTimeSection(t, stockWord);
}

function renderAllTimeSection(t, stockWord) {
  const cur = data.currency;
  const fcur = data.fundamentalCurrency ?? cur;
  const allTime = data.allTime?.[prefs.price] ?? null;
  const priceHistory = data.allTime?.price;
  const statsEl = $('alltime-stats');
  const legendEl = $('alltime-legend');
  const chartBox = $('alltime-chart').parentElement;
  const emptyEl = $('alltime-empty');

  const statCard = (label, value, sub, valueTone = '') =>
    h('div', { class: 'alltime-stat' },
      h('div', { class: 'k' }, label),
      h('div', { class: `v ${valueTone === 'pos' ? 'up' : valueTone === 'neg' ? 'down' : ''}` }, value),
      h('div', { class: 's' }, sub));
  const growthCard = (label, gain, sub) => statCard(label, signedPct(gain, 0), sub, tone(gain));
  const statCards = [];
  if (allTime) {
    statCards.push(
      growthCard(`${stockWord} (${allTime.spanYears}Y)`, allTime.stockGain, `${money(allTime.startPrice, cur)} → ${money(allTime.endPrice, cur)}`),
      growthCard(`Net income (${allTime.spanYears}Y)`, allTime.profitGain, `${compactMoney(allTime.startProfit, fcur)} → ${compactMoney(allTime.endProfit, fcur)}`),
    );
  }
  if (data.perf.all != null) {
    statCards.push(growthCard(allTime ? 'Since listing (price)' : 'Stock gain since listing (price)', data.perf.all / 100, allTime ? 'Full TradingView listing history' : 'Full listing history'));
  }
  if (priceHistory) {
    const matchingPrice = priceHistory.endProfit >= 0
      ? priceHistory.startPrice * (priceHistory.endProfit / priceHistory.startProfit)
      : null;
    const description = matchingPrice == null ? 'Net income fell more than 100%'
      : `FY${priceHistory.startYear}–${priceHistory.endYear} · Price gain only`;
    const currentPrice = h('span', { class: 'current-price' },
      '(current price: ', h('span', { id: 'alltime-current-price' }, money(data.price, cur)), ')');
    statCards.push(statCard('Price matching net income growth', [money(matchingPrice, cur), ' ', currentPrice], description));
  }
  statsEl.hidden = statCards.length === 0;
  statsEl.replaceChildren(...statCards);

  if (!allTime) {
    $('alltime-sub').textContent = 'Cumulative net income vs stock gain across available history.';
    legendEl.replaceChildren();
    chartBox.hidden = true;
    emptyEl.hidden = false;
    emptyEl.textContent = 'Needs at least two fiscal years with both a stock price and a positive starting net income.';
    destroyChart('alltime-chart');
    return;
  }

  $('alltime-sub').textContent = `Cumulative growth from FY${allTime.startYear} to FY${allTime.endYear} (${allTime.spanYears}Y) on the same timeline.`;

  legendEl.replaceChildren(legendKey('line', t.stock, stockWord), legendKey('line', t.profit, 'Net income'));
  chartBox.hidden = false;
  emptyEl.hidden = true;
  renderAllTime($('alltime-chart'), allTime, t, { stockLabel: stockWord, priceCurrency: cur, fundCurrency: fcur });
}

function renderProfile() {
  const p = data.profile ?? {};
  const facts = [
    ['CEO', p.ceo],
    ['Founded', p.founded ? String(p.founded) : null],
    ['Employees', p.employees ? compactNum(p.employees) : null],
    ['Sector', data.sector],
    ['Industry', data.industry],
    ['Dividend yield', data.dividends?.yieldPct != null ? `${data.dividends.yieldPct.toFixed(2)}%` : 'None'],
  ].filter(([, v]) => v);

  const section = $('profile-section');
  if (!facts.length && !p.about) { section.hidden = true; return; }
  section.hidden = false;
  $('profile-sub').textContent = `${data.name} (${data.symbol})`;

  const web = $('profile-website');
  if (p.website && /^https?:\/\//i.test(p.website)) {
    web.hidden = false;
    web.href = p.website;
    web.querySelector('span').textContent = p.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  } else {
    web.hidden = true;
  }

  $('profile-facts').replaceChildren(
    ...facts.map(([k, v]) => h('div', { class: 'fact' }, h('dt', {}, k), h('dd', {}, v))),
  );

  const aboutWrap = $('profile-about-wrap');
  aboutWrap.hidden = !p.about;
  if (p.about) $('profile-about').textContent = p.about;
}

/* ---------------------------------------------------------------- TAB 2: FINANCIALS & HEALTH */

function renderDonutSection({ canvasId, bodyId, emptyId, centerId, legendId, items, totalText, totalSub, formatVal, colors, t }) {
  const body = $(bodyId);
  const empty = $(emptyId);
  if (!items?.length) {
    body.hidden = true;
    empty.hidden = false;
    destroyChart(canvasId);
    return;
  }
  body.hidden = false;
  empty.hidden = true;
  const total = items.reduce((a, b) => a + b.value, 0);
  renderDonut($(canvasId), items, colors, t, formatVal);
  $(centerId).replaceChildren(h('strong', {}, totalText), totalSub ? h('span', {}, totalSub) : null);
  $(legendId).replaceChildren(
    ...items.map((item, i) =>
      h('li', {},
        h('span', { class: 'dot', style: `--c:${colors[i % colors.length]}` }),
        h('span', { class: 'lbl', title: item.label }, item.label),
        h('span', { class: 'val' }, h('b', {}, formatVal(item.value)), total > 0 ? ` (${pct(item.value / total, 1)})` : ''))),
  );
}

function renderFinancialsTab() {
  const t = getTokens();
  const palette = seriesPalette(t);
  const cur = data.fundamentalCurrency ?? data.currency;
  const isQ = prefs.finPeriod === 'quarterly';

  // 1. Ownership
  const own = data.ownership;
  renderDonutSection({
    canvasId: 'ownership-chart',
    bodyId: 'ownership-body',
    emptyId: 'ownership-empty',
    centerId: 'ownership-center',
    legendId: 'ownership-legend',
    items: own ? [{ label: 'Free float', value: own.freeFloat }, ...(own.closelyHeld > 0 ? [{ label: 'Closely held', value: own.closelyHeld }] : [])] : null,
    totalText: own ? compactNum(own.totalShares) : '',
    totalSub: 'Total shares',
    formatVal: compactNum,
    colors: [t.profit, t.stock],
    t,
  });

  // 2. Capital Structure
  const cs = data.capitalStructure ?? {};
  const capItems = [
    { label: 'Market cap', value: data.marketCap ?? cs.marketCap, color: t.s4 },
    { label: 'Total debt', value: cs.debt, color: t.s5 },
    { label: 'Cash & ST inv.', value: cs.cash, color: t.profit },
    { label: 'Enterprise value', value: cs.enterpriseValue, color: t.stock },
  ].filter((x) => x.value != null);
  const capChartEl = $('capital-chart');
  if (capItems.length >= 2) {
    capChartEl.parentElement.hidden = false;
    $('capital-empty').hidden = true;
    renderCapitalStructure(capChartEl, capItems, t, cur);
    $('capital-legend').replaceChildren(
      ...capItems.map((c) => h('li', {}, h('span', { class: 'k' }, h('span', { class: 'dot', style: `--c:${c.color}` }), c.label), h('span', { class: 'v' }, compactMoney(c.value, cur)))),
    );
  } else {
    capChartEl.parentElement.hidden = true;
    $('capital-empty').hidden = false;
    $('capital-legend').replaceChildren();
    destroyChart('capital-chart');
  }

  // Period series
  const periodRows = isQ
    ? data.quarterly.map((r) => ({ ...r, label: r.label || r.period }))
    : data.annual.map((r) => ({ ...r, label: `FY${r.year}` }));

  // 3. Growth & Profitability
  $('perf-fin-sub').textContent = isQ ? 'Last 10 quarters: revenue, net income & margin' : 'Last 10 fiscal years: revenue, net income & margin';
  $('perf-fin-legend').replaceChildren(legendKey('bar', t.stock, 'Revenue'), legendKey('bar', t.s4, 'Net income'), legendKey('line', t.profit, 'Net margin %'));
  renderPerformance($('perf-fin-chart'), periodRows, t, cur);

  // 4. Revenue to Profit Conversion
  const conv = data.conversion;
  const convBox = $('conversion-chart').parentElement;
  if (conv && renderConversion($('conversion-chart'), conv, t, cur) >= 2) {
    convBox.hidden = false;
    $('conversion-empty').hidden = true;
    $('conversion-sub').textContent = `FY${conv.year ?? ''} income statement cascade`;
  } else {
    convBox.hidden = true;
    $('conversion-empty').hidden = false;
    destroyChart('conversion-chart');
  }

  // 5. Valuation Ratios
  $('val-ratios-sub').textContent = isQ ? 'Quarterly P/E and P/S multiples' : 'Annual P/E and P/S multiples (up to 12Y)';
  $('val-ratios-legend').replaceChildren(legendKey('line', t.profit, 'P/E ratio'), legendKey('line', t.stock, 'P/S ratio'));
  const valCount = renderValuationRatios($('val-ratios-chart'), periodRows, t);
  $('val-ratios-chart').parentElement.hidden = valCount === 0;
  $('val-ratios-empty').hidden = valCount > 0;
  if (!valCount) destroyChart('val-ratios-chart');

  // 6. Debt level & coverage
  $('health-debt-sub').textContent = isQ ? 'Quarterly debt, free cash flow & cash reserves' : 'Annual debt, free cash flow & cash reserves';
  $('health-debt-legend').replaceChildren(legendKey('bar', t.s5, 'Total debt'), legendKey('bar', t.s4, 'Free cash flow'), legendKey('bar', t.stock, 'Cash & ST inv.'));
  const debtCount = renderDebtCoverage($('health-debt-chart'), periodRows, t, cur);
  $('health-debt-chart').parentElement.hidden = debtCount === 0;
  $('health-debt-empty').hidden = debtCount > 0;
  if (!debtCount) destroyChart('health-debt-chart');

  // 7. Segment revenue (Business & Region)
  const biz = data.segments?.business;
  $('seg-biz-sub').textContent = biz?.year ? `FY${biz.year} revenue by business line` : 'Revenue streams across business lines';
  renderDonutSection({
    canvasId: 'seg-biz-chart',
    bodyId: 'seg-biz-body',
    emptyId: 'seg-biz-empty',
    centerId: 'seg-biz-center',
    legendId: 'seg-biz-legend',
    items: biz?.items,
    totalText: biz ? compactMoney(biz.items.reduce((a, b) => a + b.value, 0), cur) : '',
    totalSub: biz?.year ? `FY${biz.year}` : '',
    formatVal: (v) => compactMoney(v, cur),
    colors: palette,
    t,
  });

  const reg = data.segments?.region;
  $('seg-reg-sub').textContent = reg?.year ? `FY${reg.year} revenue by geography` : 'Geographical revenue mix';
  renderDonutSection({
    canvasId: 'seg-reg-chart',
    bodyId: 'seg-reg-body',
    emptyId: 'seg-reg-empty',
    centerId: 'seg-reg-center',
    legendId: 'seg-reg-legend',
    items: reg?.items,
    totalText: reg ? compactMoney(reg.items.reduce((a, b) => a + b.value, 0), cur) : '',
    totalSub: reg?.year ? `FY${reg.year}` : '',
    formatVal: (v) => compactMoney(v, cur),
    colors: palette,
    t,
  });

  // 8. Financial position (Short-term vs Long-term Assets/Liabilities)
  const pos = isQ ? data.health?.position?.quarterly : data.health?.position?.annual;
  $('health-pos-legend').replaceChildren(legendKey('bar', t.stock, 'Assets'), legendKey('bar', t.s5, 'Liabilities'));
  const posCount = renderFinancialPosition($('health-pos-chart'), pos, t, cur);
  $('health-pos-chart').parentElement.hidden = posCount === 0;
  $('health-pos-empty').hidden = posCount > 0;
  if (!posCount) destroyChart('health-pos-chart');
}

/* ---------------------------------------------------------------- TAB 3: EARNINGS & DIVIDENDS */

function renderEarningsDividendsTab() {
  const t = getTokens();
  const cur = data.fundamentalCurrency ?? data.currency;
  const isQ = prefs.earnPeriod === 'quarterly';
  const e = data.earnings ?? {};

  $('earnings-next-date').textContent = e.nextDate
    ? `Next scheduled earnings release: ${unixDate(e.nextDate)}`
    : 'Reported results vs consensus analyst estimates';

  // Revenue estimates
  const revEst = isQ ? e.revenueQuarterly : e.revenueAnnual;
  $('earn-rev-legend').replaceChildren(legendKey('bar', t.s4, 'Actual'), legendKey('bar', t.stock, 'Consensus estimate'));
  const revCount = renderEarningsEstimates($('earn-rev-chart'), revEst, t, { isMoney: true, currency: cur });
  $('earn-rev-chart').parentElement.hidden = revCount === 0;
  $('earn-rev-empty').hidden = revCount > 0;
  if (!revCount) destroyChart('earn-rev-chart');

  // EPS estimates
  const epsEst = isQ ? e.epsQuarterly : e.epsAnnual;
  $('earn-eps-legend').replaceChildren(legendKey('bar', t.s4, 'Actual'), legendKey('bar', t.stock, 'Consensus estimate'));
  const epsCount = renderEarningsEstimates($('earn-eps-chart'), epsEst, t, { isMoney: false, currency: cur });
  $('earn-eps-chart').parentElement.hidden = epsCount === 0;
  $('earn-eps-empty').hidden = epsCount > 0;
  if (!epsCount) destroyChart('earn-eps-chart');

  // Dividend summary
  const div = data.dividends ?? {};
  const paysDiv = (div.yieldPct != null && div.yieldPct > 0) || (div.lastAmount != null && div.lastAmount > 0);
  const sumBody = $('div-summary-body');
  const sumEmpty = $('div-summary-empty');
  if (paysDiv) {
    sumBody.hidden = false;
    sumEmpty.hidden = true;
    const payout = div.payoutRatio != null ? Math.max(0, Math.min(div.payoutRatio, 100)) : 0;
    renderDonut($('div-payout-chart'), [{ label: 'Payout ratio', value: payout }, { label: 'Retained earnings', value: Math.max(0, 100 - payout) }], [t.s4, t.grid], t, (v) => `${v.toFixed(1)}%`);
    $('div-payout-center').replaceChildren(
      h('strong', {}, div.payoutRatio != null ? `${div.payoutRatio.toFixed(1)}%` : '—'),
      h('span', {}, 'Payout ratio'),
    );
    const kv = (k, v) => h('div', { class: 'kv-row' }, h('dt', {}, k), h('dd', {}, v));
    $('div-summary-list').replaceChildren(
      kv('Dividend yield (TTM)', div.yieldPct != null ? `${div.yieldPct.toFixed(2)}%` : '—'),
      kv('Last dividend amount', div.lastAmount != null ? money(div.lastAmount, cur) : '—'),
      kv('Last ex-dividend date', unixDate(div.exDate)),
      kv('Last payment date', unixDate(div.paymentDate)),
    );
  } else {
    sumBody.hidden = true;
    sumEmpty.hidden = false;
    destroyChart('div-payout-chart');
  }

  // Dividend history
  const divCount = renderDividendHistory($('div-hist-chart'), div.history, t, cur);
  $('div-hist-legend').replaceChildren(...(divCount > 0
    ? [legendKey('bar', t.s4, 'Dividends / share (FY)'), legendKey('line', t.profit, 'Dividend yield %')]
    : []));
  $('div-hist-chart').parentElement.hidden = divCount === 0;
  $('div-hist-empty').hidden = divCount > 0;
  if (!divCount) destroyChart('div-hist-chart');
}

/* ---------------------------------------------------------------- TAB 4: STATEMENTS & CSV */

function annualRows(val) {
  return data.annual.map((a, i) => ({ ...a, ...val.rows[i] }));
}

function renderAnnualTable(val) {
  const cur = data.currency;
  const fcur = data.fundamentalCurrency ?? cur;
  const profit = PROFIT_LABEL[prefs.profit];
  const NA = 'Not meaningful: no price, or the prior-year profit was zero or negative.';

  $('annual-sub').textContent = `${data.annual.length} fiscal years from TradingView · Click any column header to sort.`;
  const columns = [
    { label: 'Fiscal year', type: 'number' },
    { label: 'Price at FY end', type: 'number' },
    { label: prefs.price === 'total' ? 'Total return' : 'Stock gain', type: 'number' },
    { label: profit, type: 'number' },
    { label: `${profit} growth`, type: 'number' },
    { label: 'Revenue', type: 'number' },
    { label: 'Net income', type: 'number' },
    { label: 'Free cash flow', type: 'number' },
    { label: 'P/E', type: 'number' },
  ];
  initSortableHead($('annual-table'), columns, { defaultCol: 0, defaultDir: 'descending', statusEl: $('sort-status') });

  const cell = (valNum, text, cls = '', title) => h('td', { 'data-value': valNum ?? '', class: cls, title }, text);
  $('annual-table').tBodies[0].replaceChildren(
    ...annualRows(val).map((r) =>
      h('tr', {},
        h('th', { scope: 'row', 'data-value': r.year }, `FY${r.year}`, h('small', {}, `ends ${monthYear(r.fyEnd)}`)),
        cell(r.price, money(r.price, cur), r.price == null ? 'na' : ''),
        r.stockGain == null ? cell('', '—', 'na', NA) : cell(r.stockGain, signedPct(r.stockGain), tone(r.stockGain)),
        cell(prefs.profit === 'eps' ? r.eps : r.netIncome, prefs.profit === 'eps' ? money(r.eps, fcur) : compactMoney(r.netIncome, fcur)),
        r.profitGrowth == null ? cell('', '—', 'na', NA) : cell(r.profitGrowth, signedPct(r.profitGrowth), tone(r.profitGrowth)),
        cell(r.revenue, compactMoney(r.revenue, fcur)),
        cell(r.netIncome, compactMoney(r.netIncome, fcur), tone(r.netIncome) === 'neg' ? 'neg' : ''),
        cell(r.fcf, compactMoney(r.fcf, fcur), tone(r.fcf) === 'neg' ? 'neg' : ''),
        cell(r.pe, r.pe != null ? ratio(r.pe, 'x', 1) : '—', r.pe == null ? 'na' : ''))),
  );
}

function renderQuarterlyTable() {
  const fcur = data.fundamentalCurrency ?? data.currency;
  const q = data.quarterly;
  const hasData = q.some((r) => r.netIncome != null);
  $('csv-quarterly').disabled = !hasData;

  const columns = [
    { label: 'Quarter', type: 'text' },
    { label: 'Revenue', type: 'number' },
    { label: 'Net income', type: 'number' },
    { label: 'EPS (diluted)', type: 'number' },
    { label: 'Free cash flow', type: 'number' },
    { label: 'Net margin', type: 'number' },
  ];
  initSortableHead($('quarterly-table'), columns, { defaultCol: 0, defaultDir: 'descending', statusEl: $('sort-status') });

  const cell = (valNum, text, cls = '') => h('td', { 'data-value': valNum ?? '', class: cls }, text);
  $('quarterly-table').tBodies[0].replaceChildren(
    ...q.map((r) =>
      h('tr', {},
        h('th', { scope: 'row', 'data-value': r.period }, r.label || monthYear(r.period), h('small', {}, monthYear(r.period))),
        cell(r.revenue, compactMoney(r.revenue, fcur)),
        cell(r.netIncome, compactMoney(r.netIncome, fcur), tone(r.netIncome) === 'neg' ? 'neg' : ''),
        cell(r.eps, money(r.eps, fcur), r.eps == null ? 'na' : ''),
        cell(r.fcf, compactMoney(r.fcf, fcur), tone(r.fcf) === 'neg' ? 'neg' : ''),
        cell(r.netMargin, r.netMargin != null ? `${r.netMargin.toFixed(1)}%` : '—', r.netMargin == null ? 'na' : ''))),
  );
}

function renderQuarterlyChartOnly() {
  const t = getTokens();
  const fcur = data.fundamentalCurrency ?? data.currency;
  const q = data.quarterly;
  const hasData = q.some((r) => r.netIncome != null);
  $('quarterly-chart').parentElement.hidden = !hasData;
  if (hasData) {
    const count = drawQuarterlyChart($('quarterly-chart'), q, t, fcur);
    $('quarterly-sub').textContent = `Last ${count} reported quarters (up to 8 years). Hover a bar for revenue.`;
  } else {
    destroyChart('quarterly-chart');
    $('quarterly-sub').textContent = 'No quarterly history is available for this symbol.';
  }
}

/* ---------------------------------------------------------------- TAB 5: MARKET SCREENER */

const SCREENER_COLUMNS = [
  { label: 'Company', type: 'text' },
  { label: 'All-time stock gain', sortLabel: 'FY stock gain' },
  { label: 'Net income growth', sortLabel: 'FY profit growth' },
  { label: '(Net income growth + net dividends) ÷ stock gain', sortLabel: '(Profit growth + dividends) ÷ gain' },
  { label: 'EPS growth + dividend yield − price growth', sortLabel: 'EPS growth + dividends − price growth' },
  { label: 'Since-listing gain', sortLabel: 'Since listing' },
  { label: 'Market cap' },
  { label: 'Exchange', type: 'text' },
  { label: 'Sector', type: 'text' },
  { label: 'Price' },
  { label: 'Day %' },
  { label: 'P/E (TTM)' },
  { label: 'Revenue (FY)' },
  { label: 'Net income (FY)' },
  { label: 'Free cash flow' },
];
const STOCK_GAIN_COL = 1;
const INCOME_GROWTH_COL = 2;
const GROWTH_RATIO_COL = 3;
const GROWTH_GAP_COL = 4;
const MARKET_CAP_COL = 6;
const EXCHANGE_LABELS = { AMEX: 'NYSE American', OTC: 'OTC', TSE: 'Tokyo (TSE)', KRX: 'Korea (KRX)' };
const THEME_LABELS = { quantum: 'Quantum computing', gold: 'Gold miners' };
const GAP_REASONS = {
  eps_average_not_positive: '3Y avg EPS ≤ 0',
  incomplete_eps_history: 'Needs 13Y of EPS',
  incomplete_price_history: 'Needs 10Y of prices',
  no_dividend_data: 'No dividend data',
};
const screenerTable = $('screener-table');
const screenerSort = $('screener-sort');
let screenerSortCol = MARKET_CAP_COL;
let screenerSortDir = 'descending';
let growthBySymbol = {};
let historyLoading = false;
let historyComplete = false;
let historyTimer;

function initScreenerSort() {
  screenerSort.replaceChildren(...SCREENER_COLUMNS.map(({ label, sortLabel }, i) => h('option', { value: i }, sortLabel ?? label)));
  screenerSort.value = String(screenerSortCol);
  initSortableHead(screenerTable, SCREENER_COLUMNS, {
    defaultCol: screenerSortCol,
    statusEl: $('sort-status'),
    onSort(col, dir) {
      screenerSortCol = col;
      screenerSortDir = dir;
      screenerSort.value = String(col);
    },
  });
  screenerSort.addEventListener('change', () => {
    screenerSortCol = Number(screenerSort.value);
    screenerSortDir = SCREENER_COLUMNS[screenerSortCol].type === 'text' ? 'ascending' : 'descending';
    sortTable(screenerTable, screenerSortCol, screenerSortDir, $('sort-status'));
  });
}

function populateScreenerSectors() {
  const sectors = [...new Set(universe.map((u) => u.sector).filter(Boolean))].sort();
  const select = $('screener-sector');
  select.replaceChildren(h('option', { value: 'all' }, 'All sectors'), ...sectors.map((s) => h('option', { value: s }, s)));
}

function filteredScreenerRows() {
  const q = $('screener-search').value.trim().toLowerCase();
  const sector = $('screener-sector').value;
  const exch = $('screener-exchange').value;
  const theme = $('screener-theme').value;
  return universe.filter((u) => {
    if (exch !== 'all' && u.exchange !== exch) return false;
    if (sector !== 'all' && u.sector !== sector) return false;
    if (theme !== 'all' && !u.themes.includes(theme)) return false;
    if (q && !u.ticker.toLowerCase().includes(q)
      && !u.name.toLowerCase().includes(q)
      && !u.yahooTicker?.toLowerCase().includes(q)
      && !u.symbol.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderScreenerHighlight() {
  for (const row of screenerTable.tBodies[0].rows) {
    row.dataset.active = String(row.dataset.symbol === data?.symbol);
  }
}

function updateGrowthCells(row, result) {
  const period = result?.startYear != null ? `FY${result.startYear}–${result.endYear}` : '';
  for (const [col, field] of [[STOCK_GAIN_COL, 'stockGain'], [INCOME_GROWTH_COL, 'profitGain']]) {
    const cell = row.cells[col];
    const value = result?.[field];
    cell.dataset.value = value ?? '';
    cell.className = value == null ? 'na' : tone(value);
    cell.textContent = signedPct(value);
    if (period) cell.append(h('small', { class: 'sc-period' }, period));
  }
  const growthRatio = result?.growthRatio;
  const ratioCell = row.cells[GROWTH_RATIO_COL];
  ratioCell.dataset.value = growthRatio ?? '';
  ratioCell.className = growthRatio == null ? 'na' : '';
  ratioCell.textContent = ratio(growthRatio, '×');
  updateGrowthGapCell(row.cells[GROWTH_GAP_COL], result?.growthGap);
}

function updateGrowthGapCell(cell, gap) {
  const value = gap?.value;
  const loss = gap?.status === 'loss_making';
  cell.dataset.value = value ?? ''; // blank sorts last either way, which keeps unranked stocks out of the ranking
  cell.className = value == null ? 'na' : tone(value);
  cell.title = value == null ? ''
    : `Per year: EPS growth ${pct(gap.epsGrowth)} + dividend yield ${pct(gap.dividendYield)} − price growth ${pct(gap.priceGrowth)}`;
  cell.replaceChildren(loss ? h('span', { class: 'sc-flag' }, 'Loss-making') : signedPts(value));
  const note = loss ? [`FY${gap.lossYear} `, h('span', {}, `EPS ${money(gap.lossEps, gap.lossCurrency ?? 'USD', gap.lossEps > -0.01 ? 4 : undefined)}`)]
    : value == null ? GAP_REASONS[gap?.status] : `FY${gap.startYear}–${gap.endYear}`;
  if (note) cell.append(h('small', { class: 'sc-period' }, note));
}

async function loadScreenerHistory(retry = false) {
  if (!universe.length || historyLoading || (historyComplete && !retry)) return;
  clearTimeout(historyTimer);
  historyLoading = true;
  const status = $('screener-history-status');
  const retryButton = $('screener-retry');
  retryButton.hidden = true;
  if (!status.textContent || retry) status.textContent = 'Loading fiscal-year growth…';
  try {
    const snapshot = await getJson(`/api/screener-history${retry ? '?retry=1' : ''}`);
    let visibleChanged = false;
    for (const row of screenerTable.tBodies[0].rows) {
      const symbol = row.dataset.symbol;
      const result = snapshot.rows[symbol];
      if (JSON.stringify(result) !== JSON.stringify(growthBySymbol[symbol])) {
        updateGrowthCells(row, result);
        visibleChanged = true;
      }
    }
    growthBySymbol = snapshot.rows;
    if (visibleChanged && [STOCK_GAIN_COL, INCOME_GROWTH_COL, GROWTH_RATIO_COL, GROWTH_GAP_COL].includes(screenerSortCol)) {
      sortTable(screenerTable, screenerSortCol, screenerSortDir);
    }
    historyComplete = !snapshot.loading && !snapshot.retryAfterMs && !snapshot.error && snapshot.failed === 0;
    const message = snapshot.retryAfterMs ? 'History provider is busy. Loading will resume shortly.'
      : snapshot.loading ? (snapshot.refreshing ? 'Updating fiscal-year growth…' : 'Loading fiscal-year growth…')
      : snapshot.error ? 'Could not load fiscal-year growth.'
      : snapshot.failed ? `Could not load historical prices for ${snapshot.failed} stocks.`
      : '';
    if (status.textContent !== message) status.textContent = message;
    retryButton.hidden = snapshot.loading || Boolean(snapshot.retryAfterMs) || (!snapshot.error && !snapshot.failed);
    if (snapshot.loading || snapshot.retryAfterMs) {
      historyTimer = setTimeout(() => {
        if (tabs.current === 'panel-screener') loadScreenerHistory();
      }, Math.max(1500, snapshot.retryAfterMs));
    }
  } catch {
    status.textContent = 'Could not load fiscal-year growth.';
    retryButton.hidden = false;
  } finally {
    historyLoading = false;
  }
}

function renderScreenerTable() {
  const rows = filteredScreenerRows();
  $('screener-shown').textContent = `Showing ${rows.length} of ${universe.length} stocks`;
  $('csv-screener').disabled = !rows.length;
  $('screener-empty').hidden = !universe.length || rows.length > 0;

  const cell = (valNum, text, cls = '') => h('td', { 'data-value': valNum ?? '', class: cls }, text);
  screenerTable.tBodies[0].replaceChildren(
    ...rows.map((u) => {
      const row = h(
        'tr',
        {
          'data-symbol': u.symbol,
          'data-active': String(u.symbol === data?.symbol),
          onclick: () => {
            selectSymbol(u.symbol);
            tabs.select('panel-overview');
            $('tab-overview').focus({ preventScroll: true });
            window.scrollTo(0, 0);
          },
        },
        h('th', { scope: 'row', 'data-value': u.ticker },
          h('button', { type: 'button', class: 'sc-company', title: u.name },
            h('span', { class: 'sc-ticker' }, u.ticker), h('span', { class: 'sc-name' }, u.name))),
        h('td'),
        h('td'),
        h('td'),
        h('td'),
        cell(u.sinceListingGain, signedPct(u.sinceListingGain), u.sinceListingGain == null ? 'na' : tone(u.sinceListingGain)),
        cell(u.marketCap, compactMoney(u.marketCap, 'USD')),
        h('td', { 'data-value': EXCHANGE_LABELS[u.exchange] ?? u.exchange }, h('span', { class: 'sc-exch' }, EXCHANGE_LABELS[u.exchange] ?? u.exchange)),
        h('td', { 'data-value': u.sector ?? '', class: 'sc-sector', title: u.sector ?? '' }, u.sector ?? '—'),
        cell(u.price, money(u.price, u.currency), u.price == null ? 'na' : ''),
        cell(u.changePct, u.changePct != null ? signedPct(u.changePct / 100, 2) : '—', tone(u.changePct)),
        cell(u.pe, u.pe != null ? ratio(u.pe, 'x', 1) : '—', u.pe == null ? 'na' : ''),
        cell(u.revenue, compactMoney(u.revenue, 'USD'), u.revenue == null ? 'na' : ''),
        cell(u.netIncome, compactMoney(u.netIncome, 'USD'), tone(u.netIncome) === 'neg' ? 'neg' : ''),
        cell(u.fcf, compactMoney(u.fcf, 'USD'), tone(u.fcf) === 'neg' ? 'neg' : ''),
      );
      updateGrowthCells(row, growthBySymbol[u.symbol]);
      return row;
    }),
  );
  sortTable(screenerTable, screenerSortCol, screenerSortDir);
}

/* ---------------------------------------------------------------- CSV export */

const csvNum = (x, digits) => (x == null ? '' : Number(x.toFixed(digits)).toString());
const csvCell = (s) => {
  const str = String(s ?? '');
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
};

function exportAnnualCsv() {
  const val = currentValuation();
  const header = ['fiscal_year', 'fiscal_year_end', 'price_at_year_end', prefs.price === 'total' ? 'total_return_pct' : 'stock_gain_pct',
    'eps_diluted', 'net_income', 'revenue', 'free_cash_flow', 'pe_ratio', `${prefs.profit === 'eps' ? 'eps' : 'net_income'}_growth_pct`];
  const lines = annualRows(val).map((r) => [
    r.year, r.fyEnd ?? '', csvNum(r.price, 4), csvNum(r.stockGain == null ? null : r.stockGain * 100, 2),
    csvNum(r.eps, 4), csvNum(r.netIncome, 0), csvNum(r.revenue, 0), csvNum(r.fcf, 0), csvNum(r.pe, 2),
    csvNum(r.profitGrowth == null ? null : r.profitGrowth * 100, 2),
  ]);
  download(`${data.ticker}_annual.csv`, [header, ...lines].map((l) => l.join(',')).join('\n'));
}

function exportQuarterlyCsv() {
  const header = ['quarter', 'period_end', 'revenue', 'net_income', 'eps_diluted', 'free_cash_flow', 'net_margin_pct'];
  const lines = data.quarterly.map((r) => [
    r.label || r.period, r.period, csvNum(r.revenue, 0), csvNum(r.netIncome, 0), csvNum(r.eps, 4), csvNum(r.fcf, 0), csvNum(r.netMargin, 2),
  ]);
  download(`${data.ticker}_quarterly.csv`, [header, ...lines].map((l) => l.join(',')).join('\n'));
}

function exportScreenerCsv() {
  const stocks = new Map(universe.map((u) => [u.symbol, u]));
  const header = ['symbol', 'ticker', 'name', 'exchange', 'sector', 'price', 'price_currency', 'day_change_pct', 'market_cap', 'pe_ttm', 'revenue_fy', 'net_income_fy', 'fcf_fy',
    'themes', 'all_time_stock_gain_pct', 'all_time_net_income_growth_pct', 'start_fy', 'end_fy', 'since_listing_gain_pct',
    'all_time_net_income_growth_plus_dividends_to_stock_gain_ratio', 'all_time_net_dividend_pct',
    'eps_growth_plus_dividend_yield_minus_price_growth_pts', 'eps_growth_per_year_pct', 'avg_annual_dividend_yield_pct', 'price_growth_per_year_pct',
    'ten_year_start_fy', 'ten_year_end_fy', 'ten_year_status'];
  const asPct = (value) => value == null ? '' : csvNum(value * 100, 2);
  const lines = [...screenerTable.tBodies[0].rows].map((row) => {
    const u = stocks.get(row.dataset.symbol);
    const growth = growthBySymbol[u.symbol];
    const gap = growth?.growthGap;
    return [
      u.symbol, u.ticker, csvCell(u.name), u.exchange, csvCell(u.sector),
      csvNum(u.price, 2), u.currency ?? 'USD', csvNum(u.changePct, 2), csvNum(u.marketCap, 0), csvNum(u.pe, 2),
      csvNum(u.revenue, 0), csvNum(u.netIncome, 0), csvNum(u.fcf, 0),
      csvCell(u.themes.map((theme) => THEME_LABELS[theme]).join(', ')),
      asPct(growth?.stockGain), asPct(growth?.profitGain), growth?.startYear ?? '', growth?.endYear ?? '', asPct(u.sinceListingGain),
      growth?.growthRatio ?? '', asPct(growth?.dividendReturn),
      asPct(gap?.value), asPct(gap?.epsGrowth), asPct(gap?.dividendYield), asPct(gap?.priceGrowth),
      gap?.startYear ?? '', gap?.endYear ?? '', gap?.status ?? '',
    ];
  });
  download('market_screener.csv', [header, ...lines].map((l) => l.join(',')).join('\n'));
}

/* ---------------------------------------------------------------- wiring */

function bindSegment(name, key, after) {
  const radios = document.querySelectorAll(`input[name="${name}"]`);
  radios.forEach((r) => {
    r.checked = r.value === prefs[key];
    r.addEventListener('change', () => {
      if (!r.checked) return;
      prefs[key] = r.value;
      savePrefs();
      after();
    });
  });
}

bindSegment('exchange', 'exchange', () => {
  combo.setExchange(prefs.exchange);
  $('screener-exchange').value = prefs.exchange;
  renderScreenerTable();
});
bindSegment('profit', 'profit', () => data && renderAll());
bindSegment('price', 'price', () => data && renderAll());
bindSegment('finPeriod', 'finPeriod', () => data && renderFinancialsTab());
bindSegment('earnPeriod', 'earnPeriod', () => data && renderEarningsDividendsTab());

initScreenerSort();
$('screener-search').addEventListener('input', renderScreenerTable);
$('screener-theme').addEventListener('change', renderScreenerTable);
$('screener-sector').addEventListener('change', renderScreenerTable);
$('screener-exchange').addEventListener('change', renderScreenerTable);
$('screener-retry').addEventListener('click', () => loadScreenerHistory(true));

$('csv-annual').addEventListener('click', () => data && exportAnnualCsv());
$('csv-quarterly').addEventListener('click', () => data && exportQuarterlyCsv());
$('csv-screener').addEventListener('click', () => universe.length && exportScreenerCsv());

// Global keyboard shortcut: Ctrl+K or "/" focuses the stock search combobox
addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !inInput)) {
    e.preventDefault();
    $('stock-input').focus();
    $('stock-input').select();
  }
});

addEventListener('hashchange', () => {
  const symbol = decodeURIComponent(location.hash.slice(1)).toUpperCase();
  const match = symbol ? combo.find(symbol) : null;
  if (match && match.symbol !== data?.symbol) selectSymbol(match.symbol);
});

addEventListener('pagehide', stopLiveStream);
initTheme(() => { if (data) renderActivePanel(tabs.current); });
loadUniverse();
