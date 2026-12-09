import test from 'node:test';
import assert from 'node:assert/strict';
import { updatePositions, performance, EXPIRE_CANDLES } from '../src/positions.js';

const sig = (over = {}) => ({ symbol: 'X', side: 'LONG', status: 'ABERTO', strategy: 'T', time: 0,
  entry: 100, stop: 98, target: 104, riskPct: 2, targetPct: 4, ...over });
const c = (i, low, high, close = (low + high) / 2) => ({ openTime: i * 10, closeTime: i * 10 + 9, low, high, close });

test('vende no alvo com lucro', () => {
  const s = sig();
  const ev = updatePositions([s], 'X', [c(1, 99.5, 101), c(2, 100, 104.2)]);
  assert.equal(s.status, 'ALVO');
  assert.equal(s.resultPct, 4);
  assert.equal(ev.at(-1).type, 'close');
});

test('sai no stop com perda', () => {
  const s = sig();
  updatePositions([s], 'X', [c(1, 97.9, 100.5)]);
  assert.equal(s.status, 'STOP');
  assert.equal(s.resultPct, -2);
});

test('protege (stop na entrada) após andar 1x o risco e sai no zero a zero', () => {
  const s = sig();
  const ev = updatePositions([s], 'X', [c(1, 99.5, 102.1)]);
  assert.deepEqual(ev.map((e) => e.type), ['protect']);
  assert.equal(s.stop, 100);
  updatePositions([s], 'X', [c(1, 99.5, 102.1), c(2, 99.9, 101)]);
  assert.equal(s.status, 'STOP');
  assert.equal(s.resultPct, 0);
});

test('não reprocessa candles já vistos', () => {
  const s = sig();
  const candles = [c(1, 99.5, 102.1)];
  updatePositions([s], 'X', candles);
  assert.equal(updatePositions([s], 'X', candles).length, 0);
});

test('sinal contrário gera saída antecipada', () => {
  const s = sig();
  const fresh = [{ side: 'SHORT', time: 19, score: 70, strategy: 'Reversão RSI', reasons: ['RSI saiu da sobrecompra'] }];
  updatePositions([s], 'X', [c(1, 99.5, 101), c(2, 100.5, 101.5, 101.2)], fresh);
  assert.equal(s.status, 'SAIDA');
  assert.ok(Math.abs(s.resultPct - 1.2) < 1e-9);
  assert.match(s.exitReason, /Reversão RSI/);
});

test('operação vendida (SHORT) lucra na queda', () => {
  const s = sig({ side: 'SHORT', stop: 102, target: 96 });
  updatePositions([s], 'X', [c(1, 95.9, 100.5)]);
  assert.equal(s.status, 'ALVO');
  assert.equal(s.resultPct, 4);
});

test('expira depois do prazo', () => {
  const s = sig();
  const candles = Array.from({ length: EXPIRE_CANDLES }, (_, i) => c(i + 1, 99.6, 100.4, 100.1));
  updatePositions([s], 'X', candles);
  assert.equal(s.status, 'EXPIRADO');
});

test('desempenho separa ganhos, perdas e zerados', () => {
  const p = performance([{ status: 'ALVO', resultPct: 4 }, { status: 'STOP', resultPct: -2 },
    { status: 'STOP', resultPct: 0 }, { status: 'ABERTO' }]);
  assert.deepEqual({ ...p }, { wins: 1, losses: 1, even: 1, winRate: 50, totalPct: 2 });
});
