// Chart.js renderers themed with resolved CSS tokens (OLED dark & light).

import { pct, signedPct, shortMonthYear, monthYear, compactMoney, money, ratio } from './format.js';

const CAP_HIGH = 3;
const CAP_LOW = -1.5;
const instances = new Map();

Chart.defaults.font.family = "'Fira Sans', system-ui, -apple-system, 'Segoe UI', sans-serif";
Chart.defaults.font.size = 12;
Chart.defaults.animation = false;
Chart.defaults.maintainAspectRatio = false;

function mount(canvas, config) {
  if (!canvas) return;
  instances.get(canvas.id)?.destroy();
  instances.set(canvas.id, new Chart(canvas, config));
}

export function destroyChart(id) {
  instances.get(id)?.destroy();
  instances.delete(id);
}

export function seriesPalette(t) {
  return [t.stock, t.s4, t.profit, t.s3, t.s5, t.s6];
}

function percentAxis(values, t) {
  const finite = values.filter((v) => Number.isFinite(v));
  const hi = Math.max(0, ...finite);
  const lo = Math.min(0, ...finite);
  const clipped = hi > CAP_HIGH || lo < CAP_LOW;
  return {
    clipped,
    scale: {
      min: lo < CAP_LOW ? CAP_LOW : undefined,
      max: hi > CAP_HIGH ? CAP_HIGH : undefined,
      grace: clipped ? 0 : '8%',
      border: { display: false },
      grid: { color: (ctx) => (ctx.tick.value === 0 ? t.axis : t.grid), lineWidth: 1 },
      ticks: { color: t.muted, maxTicksLimit: 7, callback: (v) => `${Math.round(v * 100)}%` },
    },
  };
}

const tooltipBase = (t) => ({
  backgroundColor: t.surface,
  borderColor: t.axis,
  borderWidth: 1,
  titleColor: t.ink,
  bodyColor: t.ink2,
  footerColor: t.ink2,
  padding: 10,
  cornerRadius: 8,
  boxPadding: 4,
  usePointStyle: true,
});

const xAxis = (t, { autoSkip = true } = {}) => ({
  grid: { display: false },
  border: { color: t.axis },
  ticks: { color: t.muted, maxRotation: 0, autoSkip, autoSkipPadding: autoSkip ? 12 : 4 },
});

function wrapAxisLabel(text) {
  if (text.length <= 9 || !text.includes(' ')) return text;
  const mid = text.length / 2;
  let best = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ' ' && (best === -1 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  }
  return best === -1 ? text : [text.slice(0, best), text.slice(best + 1)];
}

const moneyAxis = (t, currency) => ({
  grace: '8%',
  border: { display: false },
  grid: { color: (ctx) => (ctx.tick.value === 0 ? t.axis : t.grid), lineWidth: 1 },
  ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => compactMoney(v, currency) },
});

/** Yearly stock gain vs profit growth, oldest -> newest. */
export function renderYearly(canvas, rowsNewestFirst, t, { maxYears = 12, profitLabel }) {
  const rows = rowsNewestFirst.slice(0, maxYears).filter((r) => r.stockGain != null || r.profitGrowth != null).reverse();
  const { clipped, scale } = percentAxis(rows.flatMap((r) => [r.stockGain, r.profitGrowth]), t);
  const bar = (label, key, color) => ({
    label,
    data: rows.map((r) => r[key]),
    backgroundColor: color,
    borderColor: t.surface,
    borderWidth: 2,
    borderRadius: 4,
    borderSkipped: 'start',
    maxBarThickness: 24,
    categoryPercentage: 0.85,
    barPercentage: 0.95,
  });
  mount(canvas, {
    type: 'bar',
    data: {
      labels: rows.map((r) => shortMonthYear(r.fyEnd)),
      datasets: [bar('Stock gain', 'stockGain', t.stock), bar(`${profitLabel} growth`, 'profitGrowth', t.profit)],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t), y: scale },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          filter: (item) => item.raw != null,
          callbacks: {
            title: (items) => `Fiscal year ending ${monthYear(rows[items[0].dataIndex].fyEnd)}`,
            label: (ctx) => ` ${ctx.dataset.label}: ${signedPct(ctx.raw)}`,
            afterBody: (items) => {
              const r = rows[items[0].dataIndex];
              const notes = [];
              if (r.stockGain == null) notes.push('Stock gain: no price for this year.');
              if (r.profitGrowth == null) notes.push('Profit growth: not meaningful (prior-year profit ≤ 0).');
              return notes;
            },
          },
        },
      },
    },
  });
  return { clipped, count: rows.length };
}

const endLabels = {
  id: 'endLabels',
  afterDatasetsDraw(chart, _args, opts) {
    const points = chart.data.datasets.map((_, i) => chart.getDatasetMeta(i).data.at(-1)).filter(Boolean);
    if (points.length < 2 || Math.abs(points[0].y - points[1].y) < 16) return;
    const { ctx } = chart;
    ctx.save();
    ctx.font = `600 12px ${Chart.defaults.font.family}`;
    ctx.fillStyle = opts.color;
    ctx.textBaseline = 'middle';
    chart.data.datasets.forEach((ds, i) => {
      const p = chart.getDatasetMeta(i).data.at(-1);
      const v = ds.data.at(-1);
      if (p && Number.isFinite(v)) ctx.fillText(pct(v, 1), p.x + 10, p.y);
    });
    ctx.restore();
  },
};

/** 10-year moving averages of stock gain and profit growth. */
export function renderMoving(canvas, movingNewestFirst, rowsNewestFirst, t, { profitLabel }) {
  const ma = movingNewestFirst.slice().reverse();
  const fyEnd = new Map(rowsNewestFirst.map((r) => [r.year, r.fyEnd]));
  const { clipped, scale } = percentAxis(ma.flatMap((m) => [m.avgStock, m.avgProfit]), t);
  const line = (label, key, color) => ({
    label,
    data: ma.map((m) => m[key]),
    borderColor: color,
    backgroundColor: color,
    borderWidth: 2,
    borderJoinStyle: 'round',
    borderCapStyle: 'round',
    tension: 0,
    pointRadius: 4.5,
    pointHoverRadius: 6.5,
    pointBackgroundColor: color,
    pointBorderColor: t.surface,
    pointBorderWidth: 2,
  });
  mount(canvas, {
    type: 'line',
    data: {
      labels: ma.map((m) => shortMonthYear(fyEnd.get(m.year))),
      datasets: [line(`${profitLabel} growth, 10-yr avg`, 'avgProfit', t.profit), line('Stock gain, 10-yr avg', 'avgStock', t.stock)],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { right: 54, top: 6 } },
      scales: { x: xAxis(t), y: scale },
      plugins: {
        legend: { display: false },
        endLabels: { color: t.ink },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            title: (items) => `Ten years to ${monthYear(fyEnd.get(ma[items[0].dataIndex].year))}`,
            label: (ctx) => ` ${ctx.dataset.label}: ${signedPct(ctx.raw)}`,
            afterBody: (items) => `${ma[items[0].dataIndex].pairs} comparable years in this average`,
          },
        },
      },
    },
    plugins: [endLabels],
  });
  return { clipped, count: ma.length };
}

/** Quarterly net income, oldest -> newest. */
export function renderQuarterly(canvas, quarterlyNewestFirst, t, currency) {
  const q = quarterlyNewestFirst.filter((r) => r.netIncome != null).slice().reverse();
  mount(canvas, {
    type: 'bar',
    data: {
      labels: q.map((r) => r.label || shortMonthYear(r.period)),
      datasets: [{
        label: 'Net income',
        data: q.map((r) => r.netIncome),
        backgroundColor: q.map((r) => (r.netIncome >= 0 ? t.stock : t.bad)),
        borderColor: t.surface,
        borderWidth: 2,
        borderRadius: 4,
        borderSkipped: 'start',
        maxBarThickness: 22,
      }],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t), y: moneyAxis(t, currency) },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            title: (items) => q[items[0].dataIndex].label || `Quarter ending ${monthYear(q[items[0].dataIndex].period)}`,
            label: (ctx) => ` Net income: ${compactMoney(ctx.raw, currency)}`,
            afterBody: (items) => {
              const rev = q[items[0].dataIndex].revenue;
              return rev == null ? [] : [`Revenue: ${compactMoney(rev, currency)}`];
            },
          },
        },
      },
    },
  });
  return q.length;
}

/** Reusable hollow donut chart (Ownership, Segments, Payout Ratio). */
export function renderDonut(canvas, items, colors, t, formatVal) {
  const total = items.reduce((a, b) => a + b.value, 0);
  mount(canvas, {
    type: 'doughnut',
    data: {
      labels: items.map((x) => x.label),
      datasets: [{
        data: items.map((x) => x.value),
        backgroundColor: items.map((_, i) => colors[i % colors.length]),
        borderColor: t.surface,
        borderWidth: 2,
        hoverOffset: 4,
      }],
    },
    options: {
      cutout: '68%',
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            label: (ctx) => {
              const share = total > 0 ? ` (${pct(ctx.raw / total, 1)})` : '';
              return ` ${ctx.label}: ${formatVal(ctx.raw)}${share}`;
            },
          },
        },
      },
    },
  });
}

/** Capital structure bars (Market Cap, Debt, Cash, Enterprise Value). */
export function renderCapitalStructure(canvas, items, t, currency) {
  mount(canvas, {
    type: 'bar',
    data: {
      labels: items.map((x) => wrapAxisLabel(x.label)),
      datasets: [{
        data: items.map((x) => x.value),
        backgroundColor: items.map((x) => x.color),
        borderRadius: 6,
        maxBarThickness: 44,
      }],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t, { autoSkip: false }), y: moneyAxis(t, currency) },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            title: (pts) => items[pts[0].dataIndex].label,
            label: (ctx) => ` ${items[ctx.dataIndex].label}: ${compactMoney(ctx.raw, currency)}`,
          },
        },
      },
    },
  });
}

/** Growth & Profitability: Revenue + Net Income bars with Net Margin % line. */
export function renderPerformance(canvas, rows, t, currency) {
  const list = rows.filter((r) => r.revenue != null || r.netIncome != null).slice(0, 10).reverse();
  if (!list.length) return 0;
  mount(canvas, {
    type: 'bar',
    data: {
      labels: list.map((r) => r.label),
      datasets: [
        {
          label: 'Revenue',
          data: list.map((r) => r.revenue),
          backgroundColor: t.stock,
          borderRadius: 4,
          maxBarThickness: 22,
          yAxisID: 'y',
        },
        {
          label: 'Net income',
          data: list.map((r) => r.netIncome),
          backgroundColor: t.s4,
          borderRadius: 4,
          maxBarThickness: 22,
          yAxisID: 'y',
        },
        {
          type: 'line',
          label: 'Net margin %',
          data: list.map((r) => r.netMargin),
          borderColor: t.profit,
          backgroundColor: t.profit,
          borderWidth: 2,
          pointRadius: 3.5,
          pointBackgroundColor: t.profit,
          pointBorderColor: t.surface,
          pointBorderWidth: 1.5,
          tension: 0.15,
          yAxisID: 'y1',
        },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis(t),
        y: moneyAxis(t, currency),
        y1: {
          position: 'right',
          grid: { display: false },
          border: { display: false },
          ticks: { color: t.muted, maxTicksLimit: 5, callback: (v) => `${Number(v).toFixed(0)}%` },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            label: (ctx) => {
              if (ctx.raw == null) return null;
              return ctx.dataset.yAxisID === 'y1'
                ? ` ${ctx.dataset.label}: ${Number(ctx.raw).toFixed(1)}%`
                : ` ${ctx.dataset.label}: ${compactMoney(ctx.raw, currency)}`;
            },
          },
        },
      },
    },
  });
  return list.length;
}

/** Revenue to profit conversion bar breakdown (FY). */
export function renderConversion(canvas, conv, t, currency) {
  const items = [
    { label: 'Revenue', value: conv.revenue, color: t.s4 },
    { label: 'COGS', value: conv.cogs, color: t.s5 },
    { label: 'Gross profit', value: conv.grossProfit, color: t.stock },
    { label: 'Op. income', value: conv.opIncome, color: t.s3 },
    { label: 'Net income', value: conv.netIncome, color: t.profit },
  ].filter((x) => x.value != null);
  if (items.length < 2) return 0;
  mount(canvas, {
    type: 'bar',
    data: {
      labels: items.map((x) => wrapAxisLabel(x.label)),
      datasets: [{
        data: items.map((x) => x.value),
        backgroundColor: items.map((x) => x.color),
        borderRadius: 6,
        maxBarThickness: 42,
      }],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t, { autoSkip: false }), y: moneyAxis(t, currency) },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            title: (pts) => items[pts[0].dataIndex].label,
            label: (ctx) => {
              const rev = conv.revenue;
              const share = rev > 0 ? ` (${pct(ctx.raw / rev, 1)} of rev)` : '';
              return ` ${items[ctx.dataIndex].label}: ${compactMoney(ctx.raw, currency)}${share}`;
            },
          },
        },
      },
    },
  });
  return items.length;
}

/** Valuation Ratios (P/E and P/S over time). */
export function renderValuationRatios(canvas, rows, t) {
  const list = rows.filter((r) => r.pe != null || r.ps != null).slice(0, 12).reverse();
  if (!list.length) return 0;
  mount(canvas, {
    type: 'line',
    data: {
      labels: list.map((r) => r.label),
      datasets: [
        {
          label: 'P/E',
          data: list.map((r) => r.pe),
          borderColor: t.profit,
          backgroundColor: t.profit,
          borderWidth: 2,
          pointRadius: 3.5,
          pointBorderColor: t.surface,
          pointBorderWidth: 1.5,
          tension: 0.15,
          yAxisID: 'y',
        },
        {
          label: 'P/S',
          data: list.map((r) => r.ps),
          borderColor: t.stock,
          backgroundColor: t.stock,
          borderWidth: 2,
          pointRadius: 3.5,
          pointBorderColor: t.surface,
          pointBorderWidth: 1.5,
          tension: 0.15,
          yAxisID: 'y1',
        },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis(t),
        y: {
          position: 'left',
          border: { display: false },
          grid: { color: t.grid },
          ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => `${Number(v).toFixed(0)}x` },
        },
        y1: {
          position: 'right',
          border: { display: false },
          grid: { display: false },
          ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => `${Number(v).toFixed(1)}x` },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            label: (ctx) => (ctx.raw == null ? null : ` ${ctx.dataset.label}: ${ratio(ctx.raw, 'x', 2)}`),
          },
        },
      },
    },
  });
  return list.length;
}

/** Debt level & coverage (Total Debt, Free Cash Flow, Cash & Short-Term Inv). */
export function renderDebtCoverage(canvas, rows, t, currency) {
  const list = rows.filter((r) => r.debt != null || r.fcf != null || r.cash != null).slice(0, 8).reverse();
  if (!list.length) return 0;
  mount(canvas, {
    type: 'bar',
    data: {
      labels: list.map((r) => r.label),
      datasets: [
        { label: 'Total debt', data: list.map((r) => r.debt), backgroundColor: t.s5, borderRadius: 4, maxBarThickness: 18 },
        { label: 'Free cash flow', data: list.map((r) => r.fcf), backgroundColor: t.s4, borderRadius: 4, maxBarThickness: 18 },
        { label: 'Cash & ST inv.', data: list.map((r) => r.cash), backgroundColor: t.stock, borderRadius: 4, maxBarThickness: 18 },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t), y: moneyAxis(t, currency) },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: { label: (ctx) => (ctx.raw == null ? null : ` ${ctx.dataset.label}: ${compactMoney(ctx.raw, currency)}`) },
        },
      },
    },
  });
  return list.length;
}

/** Financial position (Short-term vs Long-term Assets vs Liabilities). */
export function renderFinancialPosition(canvas, pos, t, currency) {
  if (!pos || [pos.shortAssets, pos.shortLiab, pos.longAssets, pos.longLiab].every((v) => v == null)) return 0;
  const labels = ['Short term (Current)', 'Long term (Non-current)'];
  mount(canvas, {
    type: 'bar',
    data: {
      labels: labels.map(wrapAxisLabel),
      datasets: [
        { label: 'Assets', data: [pos.shortAssets, pos.longAssets], backgroundColor: t.stock, borderRadius: 6, maxBarThickness: 54 },
        { label: 'Liabilities', data: [pos.shortLiab, pos.longLiab], backgroundColor: t.s5, borderRadius: 6, maxBarThickness: 54 },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: { x: xAxis(t, { autoSkip: false }), y: moneyAxis(t, currency) },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            title: (pts) => labels[pts[0].dataIndex],
            label: (ctx) => (ctx.raw == null ? null : ` ${ctx.dataset.label}: ${compactMoney(ctx.raw, currency)}`),
          },
        },
      },
    },
  });
  return 2;
}

/** Earnings Actual vs Consensus Estimate (Revenue or EPS). */
export function renderEarningsEstimates(canvas, rows, t, { isMoney, currency }) {
  if (!rows?.length) return 0;
  const fmt = (v) => (isMoney ? compactMoney(v, currency) : money(v, currency, 2));
  mount(canvas, {
    type: 'bar',
    data: {
      labels: rows.map((r) => r.period),
      datasets: [
        { label: 'Actual', data: rows.map((r) => r.actual), backgroundColor: t.s4, borderRadius: 4, maxBarThickness: 22 },
        { label: 'Estimate', data: rows.map((r) => r.estimate), backgroundColor: t.stock, borderRadius: 4, maxBarThickness: 22 },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis(t),
        y: isMoney
          ? moneyAxis(t, currency)
          : {
              grace: '10%',
              border: { display: false },
              grid: { color: (ctx) => (ctx.tick.value === 0 ? t.axis : t.grid), lineWidth: 1 },
              ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => money(v, currency, 2) },
            },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            label: (ctx) => (ctx.raw == null ? null : ` ${ctx.dataset.label}: ${fmt(ctx.raw)}`),
            afterBody: (items) => {
              const r = rows[items[0].dataIndex];
              if (r.actual != null && r.estimate && r.estimate !== 0) {
                const surprise = (r.actual - r.estimate) / Math.abs(r.estimate);
                return [`Surprise: ${signedPct(surprise, 2)}`];
              }
              return r.analysts ? [`Consensus of ${r.analysts} analysts`] : [];
            },
          },
        },
      },
    },
  });
  return rows.length;
}

/** Cumulative all-time stock gain vs net income growth from earliest comparable fiscal year. */
export function renderAllTime(canvas, allTime, t, { stockLabel, priceCurrency, fundCurrency }) {
  const rows = allTime.series;
  const line = (label, key, color) => ({
    label,
    data: rows.map((r) => r[key]),
    borderColor: color,
    backgroundColor: color,
    borderWidth: 2.2,
    borderJoinStyle: 'round',
    borderCapStyle: 'round',
    spanGaps: true,
    tension: 0.1,
    pointRadius: 3,
    pointHoverRadius: 5.5,
    pointBackgroundColor: color,
    pointBorderColor: t.surface,
    pointBorderWidth: 1.5,
  });
  mount(canvas, {
    type: 'line',
    data: {
      labels: rows.map((r) => shortMonthYear(r.fyEnd)),
      datasets: [line(stockLabel, 'stockCum', t.stock), line('Net income', 'profitCum', t.profit)],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis(t),
        y: {
          grace: '8%',
          border: { display: false },
          grid: { color: (ctx) => (ctx.tick.value === 0 ? t.axis : t.grid), lineWidth: 1 },
          ticks: { color: t.muted, maxTicksLimit: 7, callback: (v) => signedPct(v, 0) },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          filter: (item) => item.raw != null,
          callbacks: {
            title: (items) => `Fiscal year ending ${monthYear(rows[items[0].dataIndex].fyEnd)} (vs FY${allTime.startYear})`,
            label: (ctx) => {
              const r = rows[ctx.dataIndex];
              const rawVal = ctx.datasetIndex === 0 ? money(r.price, priceCurrency) : compactMoney(r.profit, fundCurrency);
              return ` ${ctx.dataset.label}: ${signedPct(ctx.raw, 0)} (${rawVal})`;
            },
          },
        },
      },
    },
  });
  return rows.length;
}

/** Dividend history (DPS bars + Dividend Yield % line). */
export function renderDividendHistory(canvas, history, t, currency) {
  const list = (history ?? []).filter((d) => d.dps != null && d.dps > 0).slice().reverse();
  if (!list.length) return 0;
  mount(canvas, {
    type: 'bar',
    data: {
      labels: list.map((d) => String(d.year)),
      datasets: [
        {
          label: 'Dividends / share',
          data: list.map((d) => d.dps),
          backgroundColor: t.s4,
          borderRadius: 4,
          maxBarThickness: 26,
          yAxisID: 'y',
        },
        {
          type: 'line',
          label: 'Dividend yield %',
          data: list.map((d) => d.yieldPct),
          borderColor: t.profit,
          backgroundColor: t.profit,
          borderWidth: 2,
          pointRadius: 3.5,
          pointBorderColor: t.surface,
          pointBorderWidth: 1.5,
          tension: 0.15,
          yAxisID: 'y1',
        },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis(t),
        y: {
          position: 'left',
          grace: '10%',
          border: { display: false },
          grid: { color: t.grid },
          ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => money(v, currency, 2) },
        },
        y1: {
          position: 'right',
          grace: '10%',
          border: { display: false },
          grid: { display: false },
          ticks: { color: t.muted, maxTicksLimit: 5, callback: (v) => `${Number(v).toFixed(2)}%` },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipBase(t),
          callbacks: {
            label: (ctx) => {
              if (ctx.raw == null) return null;
              return ctx.dataset.yAxisID === 'y1'
                ? ` ${ctx.dataset.label}: ${Number(ctx.raw).toFixed(2)}%`
                : ` ${ctx.dataset.label}: ${money(ctx.raw, currency, 2)}`;
            },
          },
        },
      },
    },
  });
  return list.length;
}
