// Orchestrates live fetching + computation. Everything is cached in memory only.

import { createCache } from './cache.js';
import { fetchTopByMarketCap, fetchPinnedStocks, fetchThemeStocks, fetchFiscalHistories, fetchFundamentals, fetchRichFundamentals, subscribeQuote } from './tradingview.js';
import { fetchMonthlyHistory, toYahooSymbol } from './yahoo.js';
import { computeValuation, horizonChanges, buildAllTime, computeScreenerGrowth, computeGrowthGap } from './metrics.js';
import { UpstreamError } from './http.js';

export { subscribeQuote };

const TTL = 6 * 60 * 60 * 1000; // 6 hours
const universeCache = createCache(TTL);
const themeCache = createCache(TTL);
const stockCache = createCache(TTL);
const historyCache = createCache(TTL);
let screenerHistory;

export const NASDAQ_LIMIT = 100;
export const NYSE_LIMIT = 500;

const arr = (x) => (Array.isArray(x) ? x : []);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export async function getUniverse({ force = false } = {}) {
  const [base, themes] = await Promise.all([
    universeCache.get('universe', async () => {
      const [nasdaq, nyse, pinned] = await Promise.all([
        fetchTopByMarketCap('NASDAQ', NASDAQ_LIMIT),
        fetchTopByMarketCap('NYSE', NYSE_LIMIT),
        fetchPinnedStocks(),
      ]);
      return { nasdaq, nyse, pinned };
    }, { force }),
    themeCache.get('themes', fetchThemeStocks, { force }).catch(() => null),
  ]);
  const tags = new Map((themes?.value ?? []).map((stock) => [stock.symbol, stock.themes]));
  const enrich = (stock) => {
    const yahooTicker = toYahooSymbol(stock.symbol);
    return {
      ...stock,
      themes: tags.get(stock.symbol) ?? [],
      ...(yahooTicker !== stock.ticker ? { yahooTicker } : {}),
    };
  };
  const nasdaq = base.value.nasdaq.map(enrich);
  const nyse = base.value.nyse.map(enrich);
  const included = new Set([...nasdaq, ...nyse].map((stock) => stock.symbol));
  const pinned = [];
  for (const stock of base.value.pinned) {
    if (included.has(stock.symbol)) continue;
    included.add(stock.symbol);
    pinned.push(enrich(stock));
  }
  const thematic = (themes?.value ?? []).filter((stock) => !included.has(stock.symbol)).map(enrich);
  return {
    nasdaq, nyse, pinned, thematic,
    fetchedAt: new Date(base.at).toISOString(),
    themesFetchedAt: themes ? new Date(themes.at).toISOString() : null,
    themesUnavailable: !themes,
    stale: base.stale || Boolean(themes?.stale),
  };
}

async function getScreenerGrowth(stock, fiscal) {
  const years = arr(fiscal?.fiscal_period_fy_h).map(Number);
  const profit = arr(fiscal?.net_income_fy_h).map(num);
  const eps = arr(fiscal?.earnings_per_share_diluted_fy_h).map(num);
  const fyEndUnix = num(fiscal?.fiscal_period_end_fy);
  const withLossCurrency = (gap) => (gap.status === 'loss_making'
    ? { ...gap, lossCurrency: str(fiscal?.fundamental_currency_code) ?? stock.currency ?? 'USD' }
    : gap);
  // Skip the price request if there cannot be two comparable fiscal years and EPS alone
  // already keeps the stock out of the growth-gap ranking (for example, a loss).
  const latestReported = years.findIndex((_, i) => profit[i] != null);
  const comparable = fyEndUnix != null && latestReported >= 0
    && years.some((year, i) => i > latestReported && year < years[latestReported] && profit[i] > 0);
  const growthGap = withLossCurrency(computeGrowthGap({ years, fyEndUnix, eps }));
  if (!comparable && growthGap.status !== 'incomplete_price_history') return { growthGap };

  const { value: history } = await historyCache.get(stock.symbol, () => fetchMonthlyHistory(stock.symbol));
  return {
    ...computeScreenerGrowth({ years, fyEndUnix, profit, ...history }),
    growthGap: withLossCurrency(computeGrowthGap({ years, fyEndUnix, eps, ...history })),
  };
}

async function loadScreenerGrowth(job) {
  job.fiscal ??= await fetchFiscalHistories(job.stocks.map((stock) => stock.symbol));
  const pending = job.stocks.filter((stock) => !job.results.has(stock.symbol) && !job.failed.has(stock.symbol));
  let next = 0;
  async function worker() {
    while (next < pending.length && !job.retryAt) {
      const stock = pending[next++];
      try {
        job.results.set(stock.symbol, await getScreenerGrowth(stock, job.fiscal.get(stock.symbol)));
      } catch (error) {
        if (error.status === 429) job.retryAt = Date.now() + 30_000;
        else if (isNotFound(error)) job.results.set(stock.symbol, null);
        else job.failed.add(stock.symbol);
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
}

// A new stock list starts a new run. The previous run's rows stay visible underneath until
// this run replaces them, so a refresh never blanks the screener's growth columns.
const growthRows = (job) => new Map([...job.previous, ...job.results]);

export async function getScreenerHistory({ retry = false } = {}) {
  const universe = await getUniverse();
  const key = `${universe.fetchedAt}/${universe.themesFetchedAt}`;
  if (screenerHistory?.key !== key) {
    const stocks = [...universe.thematic, ...universe.pinned, ...universe.nasdaq, ...universe.nyse];
    stocks.sort((a, b) => Number(b.themes.length > 0) - Number(a.themes.length > 0) || (b.marketCap ?? 0) - (a.marketCap ?? 0));
    const symbols = new Set(stocks.map((stock) => stock.symbol));
    const previous = new Map([...(screenerHistory ? growthRows(screenerHistory) : [])].filter(([symbol]) => symbols.has(symbol)));
    screenerHistory = { key, stocks, previous, results: new Map(), failed: new Set(), retryAt: 0, running: false, error: false };
  }
  const job = screenerHistory;
  if (!job.running && job.retryAt <= Date.now()) {
    if (retry) {
      job.failed.clear();
      job.error = false;
    }
    if (!job.error && job.results.size + job.failed.size < job.stocks.length) {
      job.retryAt = 0;
      job.running = true;
      loadScreenerGrowth(job)
        .catch((error) => {
          if (error.status === 429) job.retryAt = Date.now() + 30_000;
          else job.error = true;
        })
        .finally(() => { job.running = false; });
    }
  }
  return {
    total: job.stocks.length,
    completed: job.results.size + job.failed.size,
    failed: job.failed.size,
    error: job.error,
    loading: job.running,
    retryAfterMs: Math.max(0, job.retryAt - Date.now()),
    refreshing: job.previous.size > 0,
    rows: Object.fromEntries(growthRows(job)),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/**
 * Keeps the stock list and the screener's fiscal-year growth warm, so visitors never wait on a
 * cold fetch. Each tick reloads the stock list once it is `refreshMs` old (well inside the 6-hour
 * cache), then drives the screener run to completion, resuming after rate limits. A failed reload
 * leaves the list old, so the next tick tries again. A failed fiscal-history fetch is retried each
 * tick; stocks whose price history failed wait for the next list reload, which reruns them all, so
 * a server that Yahoo blocks does not resend ~680 requests every tick.
 */
export function startBackgroundRefresh({ refreshMs = TTL / 2, tickMs = 15 * 60 * 1000 } = {}) {
  async function tick() {
    try {
      const universe = await getUniverse();
      if (Date.now() - Date.parse(universe.fetchedAt) >= refreshMs) await getUniverse({ force: true });
      const deadline = Date.now() + tickMs;
      let snapshot = await getScreenerHistory();
      if (snapshot.error) snapshot = await getScreenerHistory({ retry: true });
      const ran = snapshot.loading || snapshot.retryAfterMs > 0;
      while ((snapshot.loading || snapshot.retryAfterMs) && Date.now() < deadline) {
        await sleep(Math.max(2000, snapshot.retryAfterMs));
        snapshot = await getScreenerHistory();
      }
      if (ran && (snapshot.loading || snapshot.retryAfterMs)) console.log(`[refresh] Screener growth still loading (${snapshot.completed} of ${snapshot.total} stocks); it continues in the background.`);
      else if (ran) console.log(`[refresh] Screener growth updated for ${snapshot.completed - snapshot.failed} of ${snapshot.total} stocks${snapshot.failed ? ` (${snapshot.failed} failed)` : ''}.`);
    } catch (error) {
      console.warn(`[refresh] ${error.message}`);
    } finally {
      setTimeout(tick, tickMs).unref();
    }
  }
  tick();
}

function monthsBack(unix, k) {
  const d = new Date(unix * 1000);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k * 3, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
}

const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);

function latestSegment(list) {
  const first = arr(list).find((entry) => Array.isArray(entry?.segments) && entry.segments.length > 0);
  if (!first) return null;
  const items = first.segments
    .map((s) => ({ label: str(s?.label), value: num(s?.value) }))
    .filter((s) => s.label && s.value != null && s.value > 0)
    .sort((a, b) => b.value - a.value);
  return items.length ? { year: first.date ?? null, items } : null;
}

function mapEstimates(list) {
  return arr(list)
    .map((row) => ({
      period: str(row?.FiscalPeriod) ?? (row?.FiscalPeriod != null ? String(row.FiscalPeriod) : null),
      actual: num(row?.Actual),
      estimate: num(row?.Estimate?.average ?? row?.Estimate?.median),
      high: num(row?.Estimate?.high),
      low: num(row?.Estimate?.low),
      analysts: num(row?.Estimate?.est_num),
      reported: Boolean(row?.IsReported),
    }))
    .filter((r) => r.period && (r.actual != null || r.estimate != null));
}

async function buildStock(symbol) {
  const [f, rich] = await Promise.all([
    fetchFundamentals(symbol),
    fetchRichFundamentals(symbol).catch(() => ({})),
  ]);
  const ticker = f.name;

  const warnings = [];
  let bars = [];
  try {
    const { value: history } = await historyCache.get(symbol, () => fetchMonthlyHistory(symbol));
    bars = history.bars;
  } catch (err) {
    warnings.push(`Price history unavailable (${err.message}); the cheap/over-hyped verdict cannot be computed.`);
  }

  const years = arr(f.fiscal_period_fy_h).map(Number);
  const netIncome = arr(f.net_income_fy_h).map(num);
  const eps = arr(f.earnings_per_share_diluted_fy_h).map(num);
  const revenue = arr(f.total_revenue_fy_h).map(num);
  const fcf = arr(f.free_cash_flow_fy_h).map(num);
  const fyEndUnix = num(f.fiscal_period_end_fy);

  const peFy = arr(rich.price_earnings_fy_h).map(num);
  const psFy = arr(rich.price_sales_fy_h).map(num);
  const marginFy = arr(rich.net_margin_fy_h).map(num);
  const debtFy = arr(rich.total_debt_fy_h).map(num);
  const cashFy = arr(rich.cash_n_short_term_invest_fy_h).map(num);
  const dpsFy = arr(rich.dps_common_stock_prim_issue_fy_h).map(num);
  const divYieldFy = arr(rich.dividends_yield_fy_h).map(num);

  if (years.length === 0) warnings.push('TradingView has no annual financial history for this symbol.');

  const valuationFor = (profit, priceField) => computeValuation({ years, fyEndUnix, profit, bars, priceField });
  const valuation = {
    eps: { price: valuationFor(eps, 'close'), total: valuationFor(eps, 'adjclose') },
    netIncome: { price: valuationFor(netIncome, 'close'), total: valuationFor(netIncome, 'adjclose') },
  };

  const annual = years.map((year, i) => ({
    year,
    fyEnd: valuation.eps.price.rows[i]?.fyEnd ?? null,
    netIncome: netIncome[i] ?? null,
    eps: eps[i] ?? null,
    revenue: revenue[i] ?? null,
    fcf: fcf[i] ?? null,
    pe: peFy[i] ?? null,
    ps: psFy[i] ?? null,
    netMargin: marginFy[i] ?? (netIncome[i] != null && revenue[i] > 0 ? (netIncome[i] / revenue[i]) * 100 : null),
    debt: debtFy[i] ?? null,
    cash: cashFy[i] ?? null,
  }));

  const quarterEnd = num(f.fiscal_period_end_fq);
  const qPeriods = arr(rich.fiscal_period_fq_h).map(str);
  const niQ = arr(f.net_income_fq_h).map(num);
  const revQ = arr(f.total_revenue_fq_h).map(num);
  const epsQ = arr(rich.earnings_per_share_diluted_fq_h).map(num);
  const fcfQ = arr(rich.free_cash_flow_fq_h).map(num);
  const peQ = arr(rich.price_earnings_fq_h).map(num);
  const psQ = arr(rich.price_sales_fq_h).map(num);
  const marginQ = arr(rich.net_margin_fq_h).map(num);
  const debtQ = arr(rich.total_debt_fq_h).map(num);
  const cashQ = arr(rich.cash_n_short_term_invest_fq_h).map(num);

  const quarterly = quarterEnd
    ? niQ.map((v, i) => ({
        period: monthsBack(quarterEnd, i),
        label: qPeriods[i] ?? monthsBack(quarterEnd, i),
        netIncome: v,
        revenue: revQ[i] ?? null,
        eps: epsQ[i] ?? null,
        fcf: fcfQ[i] ?? null,
        pe: peQ[i] ?? null,
        ps: psQ[i] ?? null,
        netMargin: marginQ[i] ?? (v != null && revQ[i] > 0 ? (v / revQ[i]) * 100 : null),
        debt: debtQ[i] ?? null,
        cash: cashQ[i] ?? null,
      }))
    : [];

  const currency = f.currency;
  const fundamentalCurrency = f.fundamental_currency_code;

  const totalShares = num(rich.total_shares_outstanding_current) ?? num(rich.total_shares_outstanding_fundamental);
  const freeFloat = num(rich.float_shares_outstanding_current);
  const closelyHeld = totalShares != null && freeFloat != null && totalShares >= freeFloat ? totalShares - freeFloat : null;

  const debtNow = num(rich.total_debt_fq) ?? debtFy[0] ?? null;
  const cashNow = num(rich.cash_n_short_term_invest_fq) ?? num(rich.cash_n_equivalents_fq) ?? cashFy[0] ?? null;

  const profile = {
    ceo: str(rich.ceo),
    founded: num(rich.founded),
    employees: num(rich.number_of_employees),
    website: str(rich.web_site_url),
    about: str(rich.business_description),
  };

  const ownership = totalShares != null && freeFloat != null
    ? { totalShares, freeFloat, closelyHeld }
    : null;

  const capitalStructure = {
    marketCap: num(f.market_cap_basic),
    debt: debtNow,
    cash: cashNow,
    enterpriseValue: num(rich.enterprise_value_current),
  };

  const conversion = revenue[0] != null
    ? {
        year: years[0] ?? null,
        revenue: revenue[0],
        cogs: num(rich.cost_of_goods_fy) != null ? Math.abs(num(rich.cost_of_goods_fy)) : null,
        grossProfit: num(rich.gross_profit_fy),
        opIncome: num(rich.oper_income_fy),
        netIncome: netIncome[0] ?? null,
      }
    : null;

  const segments = {
    business: latestSegment(rich.revenue_seg_by_business_h),
    region: latestSegment(rich.revenue_seg_by_region_h),
  };

  const earnings = {
    nextDate: num(rich.earnings_release_next_date),
    revenueAnnual: mapEstimates(rich.revenue_estimates_fy_h).slice(-8),
    revenueQuarterly: mapEstimates(rich.revenue_estimates_fq_h).slice(-8),
    epsAnnual: mapEstimates(rich.eps_estimates_fy_h).slice(-8),
    epsQuarterly: mapEstimates(rich.eps_estimates_fq_h).slice(-8),
  };

  const dividendHistory = years
    .map((year, i) => ({ year, dps: dpsFy[i] ?? null, yieldPct: divYieldFy[i] ?? null }))
    .filter((d) => d.dps != null || d.yieldPct != null)
    .slice(0, 12);

  const dividends = {
    yieldPct: num(rich.dividends_yield_current) ?? num(rich.dividends_yield),
    payoutRatio: num(rich.dividend_payout_ratio_ttm),
    lastAmount: num(rich.dividend_amount_recent),
    exDate: num(rich.dividend_ex_date_recent) ?? num(rich.ex_dividend_date_recent),
    paymentDate: num(rich.dividend_payment_date_recent) ?? num(rich.payment_date_recent),
    history: dividendHistory,
  };

  const health = {
    position: {
      annual: {
        shortAssets: num(rich.total_current_assets_fy),
        shortLiab: num(rich.total_current_liabilities_fy),
        longAssets: num(rich.total_non_current_assets_fy),
        longLiab: num(rich.total_non_current_liabilities_fy),
      },
      quarterly: {
        shortAssets: num(rich.total_current_assets_fq),
        shortLiab: num(rich.total_current_liabilities_fq),
        longAssets: num(rich.total_non_current_assets_fq),
        longLiab: num(rich.total_non_current_liabilities_fq),
      },
    },
  };

  return {
    symbol,
    ticker,
    exchange: f.exchange,
    name: f.description,
    sector: f.sector,
    industry: f.industry,
    currency,
    fundamentalCurrency,
    currencyMismatch: Boolean(currency && fundamentalCurrency && currency !== fundamentalCurrency),
    price: num(f.close),
    marketCap: num(f.market_cap_basic),
    pe: num(f.price_earnings_ttm),
    ps: num(rich.price_sales_current) ?? psFy[0] ?? null,
    epsTtm: num(f.earnings_per_share_diluted_ttm),
    epsBasicTtm: num(rich.earnings_per_share_basic_ttm),
    perf: { y1: num(f['Perf.Y']), y5: num(f['Perf.5Y']), y10: num(f['Perf.10Y']), all: num(f['Perf.All']) },
    netIncomePerf: horizonChanges(years, netIncome),
    allTime: {
      price: buildAllTime(valuation.netIncome.price.rows),
      total: buildAllTime(valuation.netIncome.total.rows),
    },
    profile,
    ownership,
    capitalStructure,
    conversion,
    segments,
    earnings,
    dividends,
    health,
    annual,
    quarterly,
    valuation,
    warnings,
  };
}

export async function getStock(symbol) {
  const { value, at, stale, error } = await stockCache.get(symbol, () => buildStock(symbol));
  return { ...value, fetchedAt: new Date(at).toISOString(), stale, ...(error ? { staleReason: error } : {}) };
}

export const isNotFound = (err) => err instanceof UpstreamError && err.status === 404;
