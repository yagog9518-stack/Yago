import test from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, rsi, atr, bollinger } from '../src/indicators.js';
import { analyze } from '../src/strategies.js';

const close = (n) => Number(n.toFixed(6));

test('SMA calcula a média móvel simples', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3).slice(2), [2, 3, 4]);
});

test('EMA começa na SMA e converge', () => {
  const e = ema([1, 2, 3, 4, 5, 6], 3);
  assert.ok(Number.isNaN(e[1]));
  assert.equal(e[2], 2);
  assert.equal(close(e[3]), 3);
});

test('RSI é 100 em alta contínua e 0 em queda contínua', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = Array.from({ length: 30 }, (_, i) => 100 - i);
  assert.equal(rsi(up).at(-1), 100);
  assert.equal(close(rsi(down).at(-1)), 0);
});

test('ATR de candles constantes é a amplitude', () => {
  const n = 30;
  const a = atr(Array(n).fill(11), Array(n).fill(9), Array(n).fill(10), 14);
  assert.equal(a.at(-1), 2);
});

test('Bollinger tem largura zero em série constante', () => {
  const b = bollinger(Array(25).fill(5));
  assert.equal(b.upper.at(-1), 5);
  assert.equal(b.width.at(-1), 0);
});

function candles(prices, volumes) {
  return prices.map((p, i) => ({
    openTime: i * 1000, closeTime: i * 1000 + 999,
    open: i ? prices[i - 1] : p, close: p, high: Math.max(p, i ? prices[i - 1] : p) * 1.001,
    low: Math.min(p, i ? prices[i - 1] : p) * 0.999, volume: volumes?.[i] ?? 100,
  }));
}

test('detecta rompimento com volume em alta (LONG)', () => {
  const prices = Array.from({ length: 260 }, (_, i) => 100 + i * 0.05 + Math.sin(i) * 0.3);
  prices.push(prices.at(-1) * 1.03);
  const vols = prices.map((_, i) => (i === prices.length - 1 ? 500 : 100));
  const { signals, snapshot } = analyze('TESTUSDT', candles(prices, vols));
  assert.equal(snapshot.trend, 'ALTA');
  const s = signals.find((x) => x.strategy === 'Rompimento c/ volume');
  assert.ok(s, 'deveria encontrar rompimento');
  assert.equal(s.side, 'LONG');
  assert.ok(s.target > s.entry && s.stop < s.entry);
  assert.ok(s.score >= 65);
});

test('detecta reversão de RSI saindo da sobrevenda', () => {
  const prices = Array.from({ length: 240 }, (_, i) => 100 + Math.sin(i / 5));
  for (let i = 0; i < 15; i++) prices.push(prices.at(-1) * 0.99);
  for (let i = 0; i < 10; i++) prices.push(prices.at(-1) * 1.012);
  // corta a série exatamente no candle em que o RSI cruza 30 para cima
  const r = rsi(prices);
  const cross = r.findIndex((v, i) => i > 240 && r[i - 1] < 30 && v >= 30);
  assert.ok(cross > 0, 'cenário deveria ter cruzamento');
  const { signals } = analyze('TESTUSDT', candles(prices.slice(0, cross + 1)));
  assert.ok(signals.some((x) => x.strategy === 'Reversão RSI' && x.side === 'LONG'));
});

test('sem dados suficientes não gera sinais', () => {
  assert.deepEqual(analyze('X', candles([1, 2, 3])).signals, []);
});
