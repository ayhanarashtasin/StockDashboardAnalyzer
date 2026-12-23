// Yahoo Finance chart endpoint (free, no key, unofficial) for monthly prices and cash dividends.
// `close` is split-adjusted price (price return). `adjclose` also reinvests dividends
// (total return). Both are kept so the dashboard can show either.

import { fetchJson, UpstreamError } from './http.js';

const HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

// TradingView writes share classes as BRK.B (Yahoo: BRK-B) and international symbols as TSE:6954 / KRX:005930.
const YAHOO_SUFFIX = { TSE: '.T', KRX: '.KS' };

export function toYahooSymbol(symbol) {
  const [exchange, ticker] = symbol.includes(':') ? symbol.split(':', 2) : ['', symbol];
  return ticker.replace(/\./g, '-') + (YAHOO_SUFFIX[exchange] ?? '');
}

// IMPORTANT: do not use `range=max` here. For long histories Yahoo then silently returns
// 3-month bars (stamped Jan/Apr/Jul/Oct), which makes every fiscal-year-end price wrong or
// missing. An explicit period keeps the bars monthly. 23 years covers the 20 fiscal years
// TradingView provides plus the prior-year price each yearly gain needs.
const HISTORY_YEARS = 23;

function parseDividends(events = {}) {
  if (events === null || typeof events !== 'object' || Array.isArray(events)) return null;
  const dividends = [];
  for (const event of Object.values(events)) {
    if (!Number.isFinite(event?.date) || !Number.isFinite(event?.amount)) return null;
    const date = new Date(event.date * 1000);
    if (!Number.isFinite(date.getTime())) return null;
    // Yahoo's cash amounts, like `close`, are split-adjusted.
    dividends.push({ month: date.toISOString().slice(0, 7), amount: event.amount });
  }
  return dividends;
}

export async function fetchMonthlyHistory(ticker) {
  const symbol = encodeURIComponent(toYahooSymbol(ticker));
  const now = Math.floor(Date.now() / 1000);
  const period1 = now - HISTORY_YEARS * 365 * 86400;
  let json;
  let lastError;
  for (const host of HOSTS) {
    try {
      json = await fetchJson(
        `https://${host}/v8/finance/chart/${symbol}?period1=${period1}&period2=${now}&interval=1mo&includeAdjustedClose=true&events=div`,
        { retries: 1 },
      );
      break;
    } catch (err) {
      lastError = err;
      if (err.status === 404) break; // unknown symbol, other host will not help
    }
  }
  if (!json) throw lastError;

  const result = json?.chart?.result?.[0];
  const stamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!stamps || !closes) throw new UpstreamError(`Yahoo has no price history for ${ticker}`, 404);
  const adj = result.indicators.adjclose?.[0]?.adjclose ?? closes;

  // Guard: the whole method assumes one bar per calendar month (the bar for a month closes on
  // that month's last trading day). Refuse anything else rather than compute wrong numbers.
  const granularity = result.meta?.dataGranularity;
  if (granularity !== '1mo') throw new UpstreamError(`Yahoo returned "${granularity}" price bars for ${ticker}, expected monthly`, 502);

  // Yahoo appends a live bar for the current month on top of that month's bar: keep the latest.
  const byMonth = new Map();
  for (let i = 0; i < stamps.length; i++) {
    if (closes[i] == null) continue;
    const d = new Date(stamps[i] * 1000);
    byMonth.set(d.getUTCFullYear() * 12 + d.getUTCMonth(), { y: d.getUTCFullYear(), m: d.getUTCMonth(), close: closes[i], adjclose: adj[i] ?? closes[i] });
  }
  const bars = [...byMonth.entries()].sort((a, b) => a[0] - b[0]).map(([, bar]) => bar);
  if (bars.length === 0) throw new UpstreamError(`Yahoo returned an empty price series for ${ticker}`, 404);

  const span = bars.length > 1 ? bars.at(-1).y * 12 + bars.at(-1).m - (bars[0].y * 12 + bars[0].m) + 1 : 1;
  if (bars.length < span * 0.75) throw new UpstreamError(`Yahoo price history for ${ticker} is too sparse to align with fiscal year-ends`, 502);
  return { bars, dividends: parseDividends(result.events?.dividends) };
}
