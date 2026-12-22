// Pure maths for the "cheap vs over-hyped" rule. No I/O, so it is easy to test.
//
// The rule (from the brief):
//   take the last 10 yearly stock gains and the last 10 yearly profit growth rates;
//   if the 10-year average stock gain is BELOW the 10-year average profit growth -> cheap
//   if it is ABOVE -> over-hyped.
//
// All series are NEWEST FIRST (index 0 = latest fiscal year), like TradingView returns them.
// Ratios are fractions (0.12 = +12%).

export const WINDOW = 10; // years in the headline average
const MIN_PAIRS_FOR_VERDICT = 3;
const LOW_CONFIDENCE_PAIRS = 5;
const DOMINANCE_SHARE = 0.5; // one year making up >50% of the absolute swings
const MOVING_AVG_MIN_PAIRS = 8;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** cur/prev - 1, only when the base is positive (a % change from <= 0 means nothing). */
export function changeRatio(cur, prev) {
  return isNum(cur) && isNum(prev) && prev > 0 ? cur / prev - 1 : null;
}

/**
 * Price at each fiscal-year end. `bars` are monthly ({y, m, close, adjclose}); the bar for
 * the fiscal year-end month closes on that month's last trading day.
 */
export function priceAtFiscalYearEnds({ years, fyEndUnix, bars, field }) {
  if (!years.length || !isNum(fyEndUnix)) return years.map(() => null);
  const end = new Date(fyEndUnix * 1000);
  const endYear = end.getUTCFullYear();
  const endMonth = end.getUTCMonth();
  const byMonth = new Map(bars.map((b) => [b.y * 12 + b.m, b[field]]));
  return years.map((label) => {
    const price = byMonth.get((endYear - (years[0] - label)) * 12 + endMonth);
    return isNum(price) ? price : null;
  });
}

/** Stock growing slower than profit = cheap, faster = over-hyped. */
export function verdictOf(stockValue, profitValue) {
  if (!isNum(stockValue) || !isNum(profitValue)) return null;
  return stockValue < profitValue ? 'cheap' : stockValue > profitValue ? 'overhyped' : 'fair';
}

function dominance(values) {
  // Which single year dominates the average? Returns { index, share } or null.
  const abs = values.map((v) => Math.abs(v));
  const total = abs.reduce((a, b) => a + b, 0);
  if (values.length < MIN_PAIRS_FOR_VERDICT || total === 0) return null;
  const max = Math.max(...abs);
  return max / total > DOMINANCE_SHARE ? { index: abs.indexOf(max), share: max / total } : null;
}

/**
 * @param years       fiscal year labels, newest first, e.g. [2026, 2025, ...]
 * @param fyEndUnix   unix seconds of the latest fiscal year end
 * @param profit      profit series aligned with `years` (EPS or net income)
 * @param bars        monthly price bars
 * @param priceField  'close' (price return) or 'adjclose' (total return)
 */
export function computeValuation({ years, fyEndUnix, profit, bars, priceField = 'close', window = WINDOW }) {
  const n = years.length;
  const prices = priceAtFiscalYearEnds({ years, fyEndUnix, bars, field: priceField });
  const endDate = isNum(fyEndUnix) ? new Date(fyEndUnix * 1000) : null;

  const rows = years.map((year, i) => {
    const consecutive = i + 1 < n && years[i] - years[i + 1] === 1;
    const stockGain = consecutive ? changeRatio(prices[i], prices[i + 1]) : null;
    const profitGrowth = consecutive ? changeRatio(profit[i], profit[i + 1]) : null;
    const fyEnd = endDate
      ? `${endDate.getUTCFullYear() - (years[0] - year)}-${String(endDate.getUTCMonth() + 1).padStart(2, '0')}`
      : null;
    return {
      year,
      fyEnd,
      price: prices[i],
      profit: isNum(profit[i]) ? profit[i] : null,
      stockGain,
      profitGrowth,
      paired: isNum(stockGain) && isNum(profitGrowth),
    };
  });

  const headline = buildHeadline(rows, prices, profit, years, bars, priceField, window);
  const movingAvg = buildMovingAverage(rows, window);
  return { rows, headline, movingAvg };
}

function buildHeadline(rows, prices, profit, years, bars, priceField, window) {
  const windowRows = rows.slice(0, window);
  const pairs = windowRows.filter((r) => r.paired);
  const stock = pairs.map((r) => r.stockGain);
  const prof = pairs.map((r) => r.profitGrowth);

  const meanStock = mean(stock);
  const meanProfit = mean(prof);
  const gap = isNum(meanStock) && isNum(meanProfit) ? meanStock - meanProfit : null;

  const verdict = pairs.length >= MIN_PAIRS_FOR_VERDICT ? verdictOf(meanStock, meanProfit) : null;

  const reasons = [];
  if (pairs.length < MIN_PAIRS_FOR_VERDICT) {
    reasons.push(
      `Only ${pairs.length} of the last ${windowRows.length} years have both a fiscal-year-end price and a usable profit growth; at least ${MIN_PAIRS_FOR_VERDICT} are needed. ` +
        `(Profit growth only counts when the previous year's profit was positive, so young or loss-making companies often can't be scored.)`,
    );
  } else if (pairs.length < LOW_CONFIDENCE_PAIRS) {
    reasons.push(`Only ${pairs.length} comparable years.`);
  }
  const domStock = dominance(stock);
  const domProfit = dominance(prof);
  if (domProfit) reasons.push(`One year (${pairs[domProfit.index].year}) makes up ${Math.round(domProfit.share * 100)}% of the profit-growth swings.`);
  if (domStock) reasons.push(`One year (${pairs[domStock.index].year}) makes up ${Math.round(domStock.share * 100)}% of the stock-gain swings.`);
  const excluded = windowRows.filter((r) => !r.paired).length;
  if (excluded > 0 && pairs.length >= MIN_PAIRS_FOR_VERDICT) {
    reasons.push(
      `${excluded} of the last ${windowRows.length} years ${excluded === 1 ? 'was' : 'were'} skipped (no price, or profit was zero/negative the year before).`,
    );
  }

  // Endpoint CAGR over the longest span (<= window) where both endpoints are usable.
  let cagr = null;
  for (let k = Math.min(window, rows.length - 1); k >= 1; k--) {
    const span = years[0] - years[k];
    if (span < 1) continue;
    if ([prices[0], prices[k], profit[0], profit[k]].every((x) => isNum(x) && x > 0)) {
      cagr = {
        years: span,
        stock: (prices[0] / prices[k]) ** (1 / span) - 1,
        profit: (profit[0] / profit[k]) ** (1 / span) - 1,
      };
      break;
    }
  }

  const latestBar = bars.at(-1);
  const sinceFyEnd = isNum(prices[0]) && latestBar && isNum(latestBar[priceField]) ? latestBar[priceField] / prices[0] - 1 : null;

  // Cross-checks. The rule uses the arithmetic mean, which one outlier year can distort,
  // so the median and the endpoint CAGR are compared the same way (stock below profit = cheap).
  const medianStock = median(stock);
  const medianProfit = median(prof);
  const signals = {
    mean: verdict,
    median: verdict ? verdictOf(medianStock, medianProfit) : null,
    cagr: verdict && cagr ? verdictOf(cagr.stock, cagr.profit) : null,
  };
  const robust = [signals.median, signals.cagr].filter(Boolean);
  const confirmations = robust.filter((v) => v === verdict).length;
  const dominated = Boolean(domStock || domProfit);
  // none          not enough data for a verdict
  // confirmed     every cross-check agrees with the mean (even if one year is large: a caution chip
  //               still shows), or, without an outlier, at least one of them agrees
  // inconclusive  the cross-checks contradict the mean AND (one year dominates it OR none agree)
  const allAgree = robust.length > 0 && confirmations === robust.length;
  let status;
  if (verdict === null) status = 'none';
  else if (allAgree) status = 'confirmed';
  else if (dominated || (robust.length > 0 && confirmations === 0)) status = 'inconclusive';
  else status = 'confirmed';

  return {
    pairs: pairs.length,
    windowYears: windowRows.length,
    meanStock,
    meanProfit,
    medianStock,
    medianProfit,
    gap,
    verdict,
    status,
    signals,
    dominated,
    lowConfidence: pairs.length < LOW_CONFIDENCE_PAIRS || dominated,
    reasons,
    cagr,
    asOf: rows[0]?.fyEnd ?? null,
    sinceFyEnd,
  };
}

/** For each year, the average of the 10 yearly values ending at that year ("moving average"). */
function buildMovingAverage(rows, window) {
  const out = [];
  for (let s = 0; s + window <= rows.length; s++) {
    const slice = rows.slice(s, s + window).filter((r) => r.paired);
    if (slice.length < MOVING_AVG_MIN_PAIRS) continue;
    out.push({
      year: rows[s].year,
      avgStock: mean(slice.map((r) => r.stockGain)),
      avgProfit: mean(slice.map((r) => r.profitGrowth)),
      pairs: slice.length,
    });
  }
  return out;
}

/** Cumulative percentage change over fixed fiscal-year horizons (e.g. 1Y, 5Y, 10Y). */
export function horizonChanges(years, series, horizons = { y1: 1, y5: 5, y10: 10 }) {
  const latestYear = years[0];
  const latestVal = series[0];
  const out = {};
  for (const [key, span] of Object.entries(horizons)) {
    const idx = isNum(latestYear) ? years.indexOf(latestYear - span) : -1;
    out[key] = idx > 0 ? changeRatio(latestVal, series[idx]) : null;
  }
  return out;
}

/**
 * Cumulative stock gain vs profit growth across the longest shared fiscal-year span
 * whose starting year has both a positive price and positive profit.
 */
export function buildAllTime(rowsNewestFirst) {
  const asc = [...rowsNewestFirst].reverse();
  const baseIdx = asc.findIndex((r) => isNum(r.price) && r.price > 0 && isNum(r.profit) && r.profit > 0);
  if (baseIdx === -1) return null;

  let endIdx = -1;
  for (let i = asc.length - 1; i > baseIdx; i--) {
    if (isNum(asc[i].price) && asc[i].price > 0 && isNum(asc[i].profit)) {
      endIdx = i;
      break;
    }
  }
  if (endIdx <= baseIdx) return null;

  const base = asc[baseIdx];
  const end = asc[endIdx];
  const spanYears = end.year - base.year;
  if (spanYears < 1) return null;

  const series = asc.slice(baseIdx, endIdx + 1).map((r) => ({
    year: r.year,
    fyEnd: r.fyEnd,
    price: r.price,
    profit: r.profit,
    stockCum: isNum(r.price) && r.price > 0 ? r.price / base.price - 1 : null,
    profitCum: isNum(r.profit) ? r.profit / base.profit - 1 : null,
  }));

  return {
    startYear: base.year,
    endYear: end.year,
    spanYears,
    startFyEnd: base.fyEnd,
    endFyEnd: end.fyEnd,
    startPrice: base.price,
    endPrice: end.price,
    startProfit: base.profit,
    endProfit: end.profit,
    stockGain: end.price / base.price - 1,
    profitGain: end.profit / base.profit - 1,
    series,
  };
}

export function computeScreenerGrowth({ years, fyEndUnix, profit, bars, dividends }) {
  const all = buildAllTime(computeValuation({ years, fyEndUnix, profit, bars }).rows);
  if (!all) return null;
  const { stockGain, profitGain, startYear, endYear, startFyEnd, endFyEnd, startPrice } = all;
  // Both prices are month-end closes. Count dividends after the starting close
  // through the ending close, even in months with a missing price bar.
  const cashPerShare = dividends?.reduce((sum, { month, amount }) =>
    month > startFyEnd && month <= endFyEnd ? sum + amount : sum, 0);
  const dividendReturn = cashPerShare == null ? null : cashPerShare / startPrice;
  const growthRatio = dividendReturn == null || stockGain === 0 ? null : (profitGain + dividendReturn) / stockGain;
  return {
    stockGain, profitGain, startYear, endYear,
    dividendReturn: isNum(dividendReturn) ? dividendReturn : null,
    growthRatio: isNum(growthRatio) ? growthRatio : null,
  };
}

const GAP_YEARS = 10; // the same span for every ranked stock
const EPS_AVERAGE_YEARS = 3;

/**
 * Growth gap = annualized diluted EPS growth + average annual dividend yield - annualized price growth.
 * A difference instead of a division, so a nearly flat share price cannot blow it up.
 *
 * EPS growth runs from the three-year average ending 10 fiscal years ago to the one ending in the
 * latest fiscal year, so both averages end where the prices are taken. Each year's cash dividends are
 * divided by the price that year started at. Price growth excludes dividends, so they count once.
 *
 * Only `status: 'ranked'` has a `value`; any other status is the reason the stock is left out.
 */
export function computeGrowthGap({ years, fyEndUnix, eps, bars = [], dividends = null }) {
  const { rows } = computeValuation({ years, fyEndUnix, profit: eps, bars });
  const end = rows.find((r) => r.profit != null);
  if (!end) return { status: 'incomplete_eps_history' };
  if (end.profit < 0) return { status: 'loss_making', lossYear: end.year, lossEps: end.profit };

  // Look years up by label: some companies have gaps in their fiscal-year list.
  const byYear = new Map(rows.map((r) => [r.year, r]));
  const yearsBack = (from, count) => Array.from({ length: count }, (_, i) => byYear.get(end.year - from - i));
  const [endEps, startEps] = [0, GAP_YEARS].map((from) => {
    const values = yearsBack(from, EPS_AVERAGE_YEARS).map((r) => r?.profit);
    return values.every(isNum) ? mean(values) : null;
  });
  if (endEps == null || startEps == null) return { status: 'incomplete_eps_history' };
  if (endEps <= 0 || startEps <= 0) return { status: 'eps_average_not_positive' };

  const points = yearsBack(0, GAP_YEARS + 1); // newest first
  if (!points.every((r) => r?.price > 0)) return { status: 'incomplete_price_history' };
  if (!dividends) return { status: 'no_dividend_data' };

  const yields = points.slice(1).map((start, i) => dividends.reduce((sum, { month, amount }) =>
    month > start.fyEnd && month <= points[i].fyEnd ? sum + amount : sum, 0) / start.price);
  const annualized = (growth) => growth ** (1 / GAP_YEARS) - 1;
  const epsGrowth = annualized(endEps / startEps);
  const dividendYield = mean(yields);
  const priceGrowth = annualized(points[0].price / points.at(-1).price);
  return {
    status: 'ranked',
    value: epsGrowth + dividendYield - priceGrowth,
    epsGrowth, dividendYield, priceGrowth,
    startYear: end.year - GAP_YEARS, endYear: end.year,
  };
}
