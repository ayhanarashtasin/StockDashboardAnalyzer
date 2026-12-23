import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFrame, parseFrames, mergeQuote, marketForSymbol, SUPPORTED_EXCHANGES, PINNED_US_TICKERS, PINNED_GLOBAL_SYMBOLS } from '../lib/tradingview.js';

test('encodes and parses concatenated TradingView frames including heartbeats', () => {
  const f1 = encodeFrame('set_auth_token', ['unauthorized_user_token']);
  const f2 = '~m~5~m~~h~12';
  const f3 = encodeFrame('quote_add_symbols', ['qs_1', 'NASDAQ:AAPL']);
  const frames = parseFrames(f1 + f2 + f3);
  assert.equal(frames.length, 3);
  assert.deepEqual(JSON.parse(frames[0]), { m: 'set_auth_token', p: ['unauthorized_user_token'] });
  assert.equal(frames[1], '~h~12');
  assert.deepEqual(JSON.parse(frames[2]), { m: 'quote_add_symbols', p: ['qs_1', 'NASDAQ:AAPL'] });
});

test('stops safely on truncated or malformed frames', () => {
  assert.deepEqual(parseFrames('not-a-frame'), []);
  assert.deepEqual(parseFrames('~m~999~m~short'), []);
  assert.deepEqual(parseFrames('~m~-5~m~abc'), []);
});

test('merges partial quote ticks and scales market cap with live price', () => {
  assert.equal(mergeQuote(null, { volume: 100 }), null);

  const first = mergeQuote(null, {
    lp: 100,
    prev_close_price: 98,
    ch: 2,
    chp: 2.04,
    volume: 1000,
    market_cap_basic: 1_000_000,
    current_session: 'market',
    lp_time: 1700000000,
  });
  assert.equal(first.price, 100);
  assert.equal(first.marketCap, 1_000_000);
  assert.equal(first.session, 'market');

  // Subsequent ticks omit market_cap_basic and prev_close_price
  const second = mergeQuote(first, { lp: 105, ch: 7, chp: 7.14, volume: 1500, lp_time: 1700000005 });
  assert.equal(second.price, 105);
  assert.equal(second.prevClose, 98);
  assert.equal(second.marketCap, 1_050_000);
  assert.equal(second.volume, 1500);
  assert.equal(second.session, 'market');
});

test('routes international symbols to regional TradingView scanners and pins all 51 tracked stocks', () => {
  assert.equal(marketForSymbol('NASDAQ:NVDA'), 'america');
  assert.equal(marketForSymbol('OTC:IFNNY'), 'america');
  assert.equal(marketForSymbol('TSE:6954'), 'japan');
  assert.equal(marketForSymbol('TSE:6981'), 'japan');
  assert.equal(marketForSymbol('KRX:005930'), 'korea');
  for (const exch of ['NASDAQ', 'NYSE', 'AMEX', 'OTC', 'TSE', 'KRX']) {
    assert.ok(SUPPORTED_EXCHANGES.includes(exch), `missing exchange ${exch}`);
  }
  assert.equal(new Set(PINNED_US_TICKERS).size, 47);
  assert.equal(new Set(PINNED_GLOBAL_SYMBOLS).size, 4);
});
