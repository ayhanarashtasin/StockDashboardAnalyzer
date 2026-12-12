// Orchestrates live fetching + computation. Everything is cached in memory only.

import { createCache } from './cache.js';
import { fetchTopByMarketCap, fetchFundamentals, fetchRichFundamentals, subscribeQuote } from './tradingview.js';
import { fetchMonthlyBars } from './yahoo.js';
import { computeValuation, horizonChanges, buildAllTime } from './metrics.js';
import { UpstreamError } from './http.js';

export { subscribeQuote };

const TTL = 6 * 60 * 60 * 1000; // 6 hours
const universeCache = createCache(TTL);
const stockCache = createCache(TTL);
const barsCache = createCache(TTL);

export const NASDAQ_LIMIT = 100;
export const NYSE_LIMIT = 500;

const arr = (x) => (Array.isArray(x) ? x : []);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export async function getUniverse() {
  const { value, at, stale } = await universeCache.get('universe', async () => {
    const [nasdaq, nyse] = await Promise.all([
      fetchTopByMarketCap('NASDAQ', NASDAQ_LIMIT),
      fetchTopByMarketCap('NYSE', NYSE_LIMIT),
    ]);
    return { nasdaq, nyse };
  });
  return { ...value, fetchedAt: new Date(at).toISOString(), stale };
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
    bars = (await barsCache.get(ticker, () => fetchMonthlyBars(ticker))).value;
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
