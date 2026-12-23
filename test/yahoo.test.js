import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMonthlyHistory, toYahooSymbol } from '../lib/yahoo.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ts = (y, m, d = 1) => Date.UTC(y, m - 1, d, 14) / 1000;
function mockChart(body, seen = []) {
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ chart: { result: [body] } }), { status: 200 });
  };
}
const series = (months, gran = '1mo') => {
  const stamps = months.map(([y, m, d]) => ts(y, m, d));
  const closes = months.map((_, i) => 100 + i);
  return { meta: { dataGranularity: gran }, timestamp: stamps, indicators: { quote: [{ close: closes }], adjclose: [{ adjclose: closes.map((c) => c * 0.9) }] } };
};
const monthly = (n) => Array.from({ length: n }, (_, i) => [2024 + Math.floor(i / 12), (i % 12) + 1]);

test('maps TradingView share-class and international symbols to Yahoo', () => {
  assert.equal(toYahooSymbol('BRK.B'), 'BRK-B');
  assert.equal(toYahooSymbol('AAPL'), 'AAPL');
  assert.equal(toYahooSymbol('NYSE:BRK.B'), 'BRK-B');
  assert.equal(toYahooSymbol('OTC:IFNNY'), 'IFNNY');
  assert.equal(toYahooSymbol('TSE:6954'), '6954.T');
  assert.equal(toYahooSymbol('TSE:6981'), '6981.T');
  assert.equal(toYahooSymbol('KRX:005930'), '005930.KS');
});

test('requests an explicit period, never range=max (which silently downgrades to 3-month bars)', async () => {
  const seen = [];
  mockChart(series(monthly(24)), seen);
  await fetchMonthlyHistory('AAPL');
  assert.match(seen[0], /period1=\d+&period2=\d+&interval=1mo/);
  assert.doesNotMatch(seen[0], /range=max/);
});

test('rejects non-monthly bars instead of computing wrong fiscal-year prices', async () => {
  mockChart(series([[2024, 1], [2024, 4], [2024, 7], [2024, 10]], '3mo'));
  await assert.rejects(() => fetchMonthlyHistory('KO'), /expected monthly/);
});

test('rejects sparse series even if the label says monthly', async () => {
  mockChart(series([[2020, 1], [2021, 1], [2022, 1], [2023, 1]]));
  await assert.rejects(() => fetchMonthlyHistory('KO'), /too sparse/);
});

test('keeps the live bar when Yahoo repeats the current month', async () => {
  mockChart(series([[2026, 10], [2026, 11], [2026, 12, 1], [2026, 12, 9]]));
  const { bars } = await fetchMonthlyHistory('AAPL');
  assert.equal(bars.length, 3); // Oct, Nov, Dec: the repeated December collapsed into one
  assert.deepEqual(bars.at(-1), { y: 2026, m: 11, close: 103, adjclose: 103 * 0.9 }); // and the later (live) one won
});

test('requests dividend events with prices and keeps each cash payment', async () => {
  const seen = [];
  const history = series(monthly(2));
  const first = ts(2024, 1, 10);
  const second = ts(2024, 1, 20);
  history.events = { dividends: { [first]: { date: first, amount: 0.25 }, [second]: { date: second, amount: 0.5 } } };
  mockChart(history, seen);
  const { dividends } = await fetchMonthlyHistory('AAPL');
  assert.equal(new URL(seen[0]).searchParams.get('events'), 'div');
  assert.deepEqual(dividends, [{ month: '2024-01', amount: 0.25 }, { month: '2024-01', amount: 0.5 }]);
});
