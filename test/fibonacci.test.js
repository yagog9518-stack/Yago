import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, pivots, macroTrend, analyzeFib } from '../src/fibonacci.js';

const H = 36e5, D = 864e5;
const bar = (t, o, h, l, c, p = H) => ({ openTime: t, closeTime: t + p - 1, open: o, high: h, low: l, close: c, volume: 1 });

test('aggregate junta 4 candles de 15m em 1 de 1h', () => {
  const m = [bar(0, 10, 11, 9, 10.5, 9e5), bar(9e5, 10.5, 12, 10, 11, 9e5), bar(18e5, 11, 11.5, 8, 9, 9e5), bar(27e5, 9, 10, 8.5, 9.5, 9e5)];
  const [h] = aggregate(m, H);
  assert.deepEqual([h.open, h.high, h.low, h.close, h.closeTime], [10, 12, 8, 9.5, H - 1]);
});

test('pivots encontra topo e fundo confirmados', () => {
  const p = [1, 2, 3, 9, 3, 2, 1, 0.5, 1, 2, 3].map((v, i) => bar(i * H, v, v + 0.1, v - 0.1, v));
  const piv = pivots(p, 3);
  assert.ok(piv.some((x) => x.type === 'H' && x.i === 3));
  assert.ok(piv.some((x) => x.type === 'L' && x.i === 7));
});

// Cenário: tendência diária de alta, impulso de 1h de 100 -> 110, recuo até 61,8% e rejeição no 15m
function scenario() {
  const d1 = Array.from({ length: 60 }, (_, i) => { const v = 60 + i * 0.7; return bar(i * D, v - 0.3, v + 0.5, v - 0.8, v, D); });
  const h1 = [];
  let t = 60 * D;
  for (let i = 0; i < 80; i++) { const v = 99.9 + Math.sin(i / 3) * 0.1; h1.push(bar(t, v, v + 0.2, v - 0.2, v)); t += H; }
  for (let i = 1; i <= 10; i++) { const v = 100 + i; h1.push(bar(t, v - 1, v + (i === 10 ? 0 : 0.2), v - 1.1, v)); t += H; }
  for (const v of [109, 108, 107, 106, 105.2, 104.6]) { h1.push(bar(t, v + 0.6, v + 0.7, v - 0.2, v)); t += H; }
  const m15 = [bar(t, 104.6, 104.7, 104.0, 104.1, 9e5), bar(t + 9e5, 104.1, 104.3, 103.9, 104.0, 9e5), bar(t + 18e5, 103.9, 104.7, 103.55, 104.6, 9e5)];
  return { d1, h1, m15 };
}

test('tendência macro diária de alta', () => {
  assert.equal(macroTrend(scenario().d1).dir, 'ALTA');
});

test('gera compra no recuo de 61,8% com rejeição no 15m', () => {
  const { d1, h1, m15 } = scenario();
  const { signals } = analyzeFib('X', m15, h1, d1);
  assert.equal(signals.length, 1);
  const s = signals[0];
  assert.equal(s.side, 'LONG');
  assert.equal(s.fibLevel, 0.618);
  assert.ok(Math.abs(s.target - 110) < 1e-9, 'alvo no topo do impulso');
  assert.ok(s.stop < 110 - 0.786 * 10 && s.stop > 101, 'stop logo abaixo de 78,6%');
  assert.ok((s.target - s.entry) / (s.entry - s.stop) >= 1.5);
});

test('não compra sem rejeição no 15m', () => {
  const { d1, h1, m15 } = scenario();
  m15[2] = { ...m15[2], close: 103.95 }; // fechou abaixo da máxima anterior
  assert.equal(analyzeFib('X', m15, h1, d1).signals.length, 0);
});

test('não compra contra a tendência diária', () => {
  const { d1, h1, m15 } = scenario();
  const down = d1.map((c, i) => ({ ...c, close: 120 - i * 0.7, open: 120 - i * 0.7, high: 121 - i * 0.7, low: 119 - i * 0.7 }));
  assert.equal(analyzeFib('X', m15, h1, down).signals.length, 0);
});
