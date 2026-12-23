import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeRatio, mean, median, priceAtFiscalYearEnds, computeValuation, horizonChanges, buildAllTime, computeScreenerGrowth, computeGrowthGap } from '../lib/metrics.js';
import { money } from '../public/js/format.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

// Monthly bars: December of each year closes at `prices[year]`.
const decBars = (prices) => Object.entries(prices).map(([y, close]) => ({ y: +y, m: 11, close, adjclose: close }));
const unix = (y, m /* 1-12 */) => Date.UTC(y, m - 1, 28) / 1000;

test('changeRatio only works from a positive base', () => {
  near(changeRatio(120, 100), 0.2);
  near(changeRatio(50, 100), -0.5);
  assert.equal(changeRatio(10, 0), null);
  assert.equal(changeRatio(10, -5), null);
  assert.equal(changeRatio(null, 5), null);
  near(changeRatio(-25, 100), -1.25); // a swing into loss is a real, large decline
});

test('mean / median', () => {
  near(mean([1, 2, 3]), 2);
  assert.equal(mean([]), null);
  assert.equal(median([5, 1, 3]), 3);
  near(median([1, 2, 3, 4]), 2.5);
});

test('prices are taken at the fiscal-year-end month, not December', () => {
  // Fiscal year ends in September (Apple-style): FY2026 ends Sep 2026, FY2025 ends Sep 2025.
  const bars = [
    { y: 2025, m: 8, close: 100, adjclose: 100 },
    { y: 2025, m: 11, close: 999, adjclose: 999 },
    { y: 2026, m: 8, close: 150, adjclose: 150 },
  ];
  const out = priceAtFiscalYearEnds({ years: [2026, 2025, 2024], fyEndUnix: unix(2026, 9), bars, field: 'close' });
  assert.deepEqual(out, [150, 100, null]);
});

test('verdict: stock growing slower than profit is cheap, faster is over-hyped', () => {
  // Profit +20%/yr for 6 years, stock +10%/yr  -> cheap
  const years = [2025, 2024, 2023, 2022, 2021, 2020, 2019];
  const profit = years.map((_, i) => 100 * 1.2 ** (years.length - 1 - i));
  const slow = Object.fromEntries(years.map((y, i) => [y, 100 * 1.1 ** (years.length - 1 - i)]));
  const fast = Object.fromEntries(years.map((y, i) => [y, 100 * 1.4 ** (years.length - 1 - i)]));

  const cheap = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(slow) });
  assert.equal(cheap.headline.pairs, 6);
  near(cheap.headline.meanStock, 0.1);
  near(cheap.headline.meanProfit, 0.2);
  assert.equal(cheap.headline.verdict, 'cheap');
  near(cheap.headline.cagr.stock, 0.1);
  near(cheap.headline.cagr.profit, 0.2);
  assert.equal(cheap.headline.cagr.years, 6);

  const hyped = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(fast) });
  assert.equal(hyped.headline.verdict, 'overhyped');
  assert.ok(hyped.headline.gap > 0);
});

test('a year whose prior-year profit was <= 0 is skipped, not averaged in', () => {
  const years = [2025, 2024, 2023, 2022, 2021];
  const profit = [150, 100, -20, 80, 60]; // 2023 growth is from 80 -> -20 (valid), 2024 from -20 (skipped)
  const prices = { 2025: 150, 2024: 120, 2023: 100, 2022: 90, 2021: 80 };
  const v = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(prices) });
  const byYear = Object.fromEntries(v.rows.map((r) => [r.year, r]));
  assert.equal(byYear[2024].profitGrowth, null);
  assert.equal(byYear[2024].paired, false);
  near(byYear[2023].profitGrowth, -20 / 80 - 1);
  assert.equal(v.headline.pairs, 3); // 2025, 2023, 2022
});

test('short history gives no verdict; <5 comparable years is flagged low-confidence', () => {
  const none = computeValuation({
    years: [2025, 2024],
    fyEndUnix: unix(2025, 12),
    profit: [120, 100],
    bars: decBars({ 2025: 150, 2024: 100 }),
  });
  assert.equal(none.headline.verdict, null);
  assert.equal(none.headline.pairs, 1);

  const years = [2025, 2024, 2023, 2022];
  const few = computeValuation({
    years,
    fyEndUnix: unix(2025, 12),
    profit: [130, 120, 110, 100],
    bars: decBars({ 2025: 140, 2024: 130, 2023: 120, 2022: 100 }),
  });
  assert.equal(few.headline.pairs, 3);
  assert.ok(few.headline.verdict);
  assert.equal(few.headline.lowConfidence, true);
});

test('a tiny profit base that explodes is flagged as dominating the average', () => {
  const years = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018];
  const profit = [200, 100, 1, 1, 1.05, 1.1, 1.2, 1.3].map((x, i) => (i === 2 ? 0.01 : x)); // 0.01 -> 100 = +999,900%
  const prices = { 2025: 150, 2024: 140, 2023: 130, 2022: 120, 2021: 110, 2020: 100, 2019: 95, 2018: 90 };
  const v = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(prices) });
  assert.equal(v.headline.lowConfidence, true);
  assert.ok(v.headline.reasons.some((r) => /profit-growth swings/.test(r)));
  // The robust medians sit far below the distorted mean.
  assert.ok(v.headline.medianProfit < v.headline.meanProfit / 100);
});

test('status: confirmed when median/CAGR agree, inconclusive when an outlier drives the mean', () => {
  // Steady case: profit +20%, stock +10% every year -> every signal says cheap.
  const years = [2025, 2024, 2023, 2022, 2021, 2020, 2019];
  const profit = years.map((_, i) => 100 * 1.2 ** (years.length - 1 - i));
  const prices = Object.fromEntries(years.map((y, i) => [y, 100 * 1.1 ** (years.length - 1 - i)]));
  const ok = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(prices) });
  assert.equal(ok.headline.status, 'confirmed');
  assert.deepEqual(ok.headline.signals, { mean: 'cheap', median: 'cheap', cagr: 'cheap' });

  // Berkshire-style: one +1900% profit year makes the mean say "cheap", but the stock actually
  // outgrew profit by median and by CAGR -> the headline must not be trusted.
  const y2 = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018];
  const eps = [31, 41, 44, 39, 17.8, 33, 1.63, 18];
  const px = { 2025: 520, 2024: 450, 2023: 360, 2022: 310, 2021: 300, 2020: 230, 2019: 226, 2018: 204 };
  const tricky = computeValuation({ years: y2, fyEndUnix: unix(2025, 12), profit: eps, bars: decBars(px) });
  assert.equal(tricky.headline.verdict, 'cheap');
  assert.equal(tricky.headline.dominated, true);
  assert.equal(tricky.headline.status, 'inconclusive');
  assert.equal(tricky.headline.signals.median, 'overhyped');
});

test('an outlier year alone does not force "inconclusive" when median and CAGR both agree', () => {
  // One big profit year (+400%) inflates the mean, but the stock still lags profit by every measure.
  const years = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018];
  const profit = [500, 100, 90, 80, 70, 60, 50, 45];
  const px = { 2025: 150, 2024: 140, 2023: 132, 2022: 125, 2021: 118, 2020: 110, 2019: 104, 2018: 100 };
  const v = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(px) });
  assert.equal(v.headline.dominated, true);
  assert.deepEqual(v.headline.signals, { mean: 'cheap', median: 'cheap', cagr: 'cheap' });
  assert.equal(v.headline.status, 'confirmed');
  assert.equal(v.headline.lowConfidence, true); // the caution chip still shows
});

test('status is none without enough history', () => {
  const v = computeValuation({ years: [2025, 2024], fyEndUnix: unix(2025, 12), profit: [2, 1], bars: decBars({ 2025: 2, 2024: 1 }) });
  assert.equal(v.headline.status, 'none');
});

test('moving average needs a full 10-year window', () => {
  const years = Array.from({ length: 14 }, (_, i) => 2025 - i);
  const profit = years.map((_, i) => 100 * 1.1 ** (years.length - 1 - i));
  const prices = Object.fromEntries(years.map((y, i) => [y, 50 * 1.05 ** (years.length - 1 - i)]));
  const v = computeValuation({ years, fyEndUnix: unix(2025, 12), profit, bars: decBars(prices) });
  assert.equal(v.movingAvg[0].year, 2025);
  near(v.movingAvg[0].avgProfit, 0.1);
  near(v.movingAvg[0].avgStock, 0.05);
  assert.ok(v.movingAvg.length >= 4);
});

test('missing price history does not crash', () => {
  const v = computeValuation({ years: [2025, 2024, 2023], fyEndUnix: unix(2025, 12), profit: [3, 2, 1], bars: [] });
  assert.equal(v.headline.verdict, null);
  assert.equal(v.headline.sinceFyEnd, null);
});

test('horizonChanges computes 1Y, 5Y, and 10Y cumulative profit growth from positive bases', () => {
  const years = Array.from({ length: 12 }, (_, i) => 2026 - i); // 2026..2015
  const netIncome = years.map((y) => (y === 2026 ? 200 : y === 2025 ? 160 : y === 2021 ? 100 : y === 2016 ? 50 : 80));
  const out = horizonChanges(years, netIncome);
  near(out.y1, 200 / 160 - 1);
  near(out.y5, 200 / 100 - 1);
  near(out.y10, 200 / 50 - 1);

  // Short history & negative base year return null where inapplicable
  const short = horizonChanges([2026, 2025, 2021], [100, -20, 50]);
  assert.equal(short.y1, null);
  near(short.y5, 1);
  assert.equal(short.y10, null);
});

test('buildAllTime anchors on earliest year with positive price and profit', () => {
  // 2020 had a loss (-10) and 2021 had no price -> anchor must start at 2022.
  const rows = [
    { year: 2025, fyEnd: '2025-12', price: 300, profit: 400 },
    { year: 2024, fyEnd: '2024-12', price: 200, profit: 250 },
    { year: 2023, fyEnd: '2023-12', price: 150, profit: 150 },
    { year: 2022, fyEnd: '2022-12', price: 100, profit: 100 },
    { year: 2021, fyEnd: '2021-12', price: null, profit: 80 },
    { year: 2020, fyEnd: '2020-12', price: 50, profit: -10 },
  ];
  const all = buildAllTime(rows);
  assert.equal(all.startYear, 2022);
  assert.equal(all.endYear, 2025);
  assert.equal(all.spanYears, 3);
  near(all.stockGain, 2); // 300 / 100 - 1
  near(all.profitGain, 3); // 400 / 100 - 1
  assert.equal(all.series.length, 4);
  near(all.series[0].stockCum, 0);
  near(all.series[0].profitCum, 0);
  near(all.series.at(-1).stockCum, 2);
  near(all.series.at(-1).profitCum, 3);

  assert.equal(buildAllTime([{ year: 2025, fyEnd: '2025-12', price: 100, profit: 50 }]), null);
});

test('screener ratio adds unreinvested dividends over the matched fiscal-year span', () => {
  const growth = computeScreenerGrowth({
    years: [2025, 2024, 2023],
    fyEndUnix: unix(2025, 9),
    profit: [150, 100, -10],
    bars: [
      { y: 2023, m: 8, close: 50 },
      { y: 2024, m: 8, close: 100 },
      { y: 2025, m: 8, close: 125 },
    ],
    dividends: [
      { month: '2024-09', amount: 20 }, // already passed at the starting close
      { month: '2024-10', amount: 3 },
      { month: '2025-09', amount: 2 },
      { month: '2025-10', amount: 10 }, // after the ending close
    ],
  });
  assert.equal(growth.startYear, 2024);
  near(growth.stockGain, 0.25);
  near(growth.profitGain, 0.5);
  near(growth.dividendReturn, 0.05);
  near(growth.growthRatio, 2.2);
});

test('screener distinguishes no dividends from missing data and handles zero stock gain', () => {
  const input = {
    years: [2025, 2024],
    fyEndUnix: unix(2025, 12),
    profit: [150, 100],
    bars: decBars({ 2024: 100, 2025: 125 }),
  };
  const noDividends = computeScreenerGrowth({ ...input, dividends: [] });
  assert.equal(noDividends.dividendReturn, 0);
  near(noDividends.growthRatio, 2);
  const missingDividends = computeScreenerGrowth({ ...input, dividends: null });
  assert.equal(missingDividends.dividendReturn, null);
  assert.equal(missingDividends.growthRatio, null);
  const flatPrice = computeScreenerGrowth({ ...input, bars: decBars({ 2024: 100, 2025: 100 }), dividends: [] });
  assert.equal(flatPrice.growthRatio, null);
});

// Growth-gap fixture: FY2025 back to FY2013, December year-ends. Both three-year EPS averages hold
// uneven years, and each year pays `dividendYield` of that year's own starting price in two payments.
function gapInput({ epsGrowth = 0.09, priceGrowth = 0.05, dividendYield = 0.03 } = {}) {
  const years = Array.from({ length: 13 }, (_, i) => 2025 - i);
  const end = (1 + epsGrowth) ** 10; // average EPS starts at 1
  const eps = [end * 1.5, end * 0.7, end * 0.8, 9, 9, 9, 9, 9, 9, 9, 0.1, 1.9, 1];
  const prices = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [2015 + i, 100 * (1 + priceGrowth) ** i]));
  const dividends = Array.from({ length: 10 }, (_, i) => 2016 + i).flatMap((year) =>
    ['03', '12'].map((month) => ({ month: `${year}-${month}`, amount: (prices[year - 1] * dividendYield) / 2 })));
  return { years, fyEndUnix: unix(2025, 12), eps, bars: decBars(prices), dividends };
}

test('growth gap: 9% EPS growth + 3% dividend yield - 5% price growth = +7 points', () => {
  const gap = computeGrowthGap(gapInput());
  assert.equal(gap.status, 'ranked');
  near(gap.epsGrowth, 0.09);
  near(gap.dividendYield, 0.03); // against each year's own starting price, not the first one
  near(gap.priceGrowth, 0.05);
  near(gap.value, 0.07);
  assert.deepEqual([gap.startYear, gap.endYear], [2015, 2025]);
});

test('growth gap: a flat share price scores +12 points instead of blowing up', () => {
  near(computeGrowthGap(gapInput({ priceGrowth: 0 })).value, 0.12);
});

test('growth gap keeps the same 10-year span when more history exists', () => {
  const input = gapInput();
  const longer = {
    ...input,
    years: [...input.years, 2012, 2011, 2010],
    eps: [...input.eps, 50, 60, 70],
    bars: [...decBars({ 2012: 1, 2013: 2, 2014: 3 }), ...input.bars],
    dividends: [{ month: '2015-12', amount: 40 }, ...input.dividends, { month: '2026-01', amount: 40 }], // outside the span
  };
  assert.deepEqual(computeGrowthGap(longer), computeGrowthGap(input));
});

test('growth gap flags a loss in the latest fiscal year, even without prices or a long history', () => {
  const input = gapInput();
  const loss = { status: 'loss_making', lossYear: 2025, lossEps: -0.4 };
  assert.deepEqual(computeGrowthGap({ ...input, eps: [-0.4, ...input.eps.slice(1)] }), loss);
  assert.deepEqual(computeGrowthGap({ years: [2025, 2024], fyEndUnix: unix(2025, 12), eps: [-0.4, 1] }), loss);
});

test('growth gap leaves out a zero or negative three-year EPS average at either end', () => {
  const input = gapInput();
  const status = (eps) => computeGrowthGap({ ...input, eps }).status;
  assert.equal(status([1.3, -1.5, -0.5, ...input.eps.slice(3)]), 'eps_average_not_positive'); // profitable again, average still negative
  assert.equal(status([...input.eps.slice(0, 10), -1, 0.5, 0.5]), 'eps_average_not_positive'); // exactly zero
  assert.equal(status([...input.eps.slice(0, 10), -2, 0.5, 0.5]), 'eps_average_not_positive');
});

test('growth gap needs every EPS year it averages, matched by fiscal-year label', () => {
  const input = gapInput();
  const hole = [...input.eps];
  hole[11] = null;
  assert.equal(computeGrowthGap({ ...input, eps: hole }).status, 'incomplete_eps_history');
  assert.equal(computeGrowthGap({ ...input, years: input.years.slice(0, 12), eps: input.eps.slice(0, 12) }).status, 'incomplete_eps_history');
  const skipped = input.years.map((year) => (year <= 2014 ? year - 1 : year)); // no FY2014
  assert.equal(computeGrowthGap({ ...input, years: skipped }).status, 'incomplete_eps_history');
  assert.equal(computeGrowthGap({ years: [], fyEndUnix: null, eps: [] }).status, 'incomplete_eps_history');
});

test('growth gap needs all eleven year-end prices, and tells no dividends from missing data', () => {
  const input = gapInput();
  assert.equal(computeGrowthGap({ ...input, bars: input.bars.slice(1) }).status, 'incomplete_price_history');
  assert.equal(computeGrowthGap({ ...input, bars: input.bars.filter((b) => b.y !== 2020) }).status, 'incomplete_price_history');
  assert.equal(computeGrowthGap({ ...input, dividends: null }).status, 'no_dividend_data');
  const none = computeGrowthGap({ ...input, dividends: [] });
  assert.equal(none.dividendYield, 0);
  near(none.value, 0.04);
});

test('money formats currencies with native decimal precision unless overridden', () => {
  assert.equal(money(341.5, 'USD'), '$341.50');
  assert.equal(money(6034, 'JPY'), '¥6,034');
  assert.equal(money(180800, 'KRW'), '₩180,800');
  assert.equal(money(-0.0034, 'USD', 4), '−$0.0034');
});
