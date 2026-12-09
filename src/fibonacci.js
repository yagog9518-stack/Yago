// Estratégia "Fibonacci + Suporte/Resistência" em 3 tempos gráficos:
//   1d  -> tendência macro (só compra em alta, só vende em baixa)
//   1h  -> último impulso, níveis de Fibonacci e suportes/resistências
//   15m -> gatilho de entrada (rejeição no nível)
// Recebe apenas candles FECHADOS de cada tempo gráfico.
import { ema, atr, rsi, last } from './indicators.js';

export const FIB = { stopFib: 0.786, targetExt: 0, minRR: 1.5, minTargetPct: 1, pivot: 3, impulseLookback: 48, minImpulseAtr: 3, expireCandles: 96 };

// Agrupa candles em um tempo gráfico maior (ex.: 15m -> 1h). Usado no backtest.
export function aggregate(candles, periodMs) {
  const out = [];
  let cur = null;
  for (const c of candles) {
    const start = Math.floor(c.openTime / periodMs) * periodMs;
    if (!cur || cur.openTime !== start) {
      cur = { openTime: start, closeTime: start + periodMs - 1, open: c.open, high: c.high, low: c.low, close: c.close, volume: 0 };
      out.push(cur);
    }
    cur.high = Math.max(cur.high, c.high);
    cur.low = Math.min(cur.low, c.low);
    cur.close = c.close;
    cur.volume += c.volume;
  }
  return out;
}

// Topos e fundos confirmados (n candles de cada lado)
export function pivots(c, n = FIB.pivot) {
  const out = [];
  for (let i = n; i < c.length - n; i++) {
    let hi = true, lo = true;
    for (let k = 1; k <= n; k++) {
      if (c[i - k].high >= c[i].high || c[i + k].high > c[i].high) hi = false;
      if (c[i - k].low <= c[i].low || c[i + k].low < c[i].low) lo = false;
    }
    if (hi) out.push({ i, type: 'H', price: c[i].high, time: c[i].openTime });
    if (lo) out.push({ i, type: 'L', price: c[i].low, time: c[i].openTime });
  }
  return out;
}

export function macroTrend(d1) {
  if (d1.length < 55) return null;
  const close = d1.map((c) => c.close);
  const e20 = ema(close, 20), e50 = ema(close, 50);
  const price = last(close);
  if (price > last(e50) && last(e20) > last(e50)) return { dir: 'ALTA', strong: last(e20) > last(e20, 5) };
  if (price < last(e50) && last(e20) < last(e50)) return { dir: 'BAIXA', strong: last(e20) < last(e20, 5) };
  return { dir: 'LATERAL', strong: false };
}

const fmtPct = (x) => `${(x * 100).toFixed(1).replace('.', ',')}%`;

export function analyzeFib(symbol, m15, h1, d1, opt = FIB) {
  if (m15.length < 3 || h1.length < 60) return { snapshot: null, signals: [] };
  const trend = macroTrend(d1);
  const c = last(m15), p = last(m15, 1);
  const a1 = last(atr(h1.map((x) => x.high), h1.map((x) => x.low), h1.map((x) => x.close), 14));
  const snapshot = {
    symbol, price: c.close, trend: trend?.dir ?? 'LATERAL',
    rsi: last(rsi(h1.map((x) => x.close), 14)), atrPct: (a1 / c.close) * 100,
  };
  if (!trend || trend.dir === 'LATERAL') return { snapshot, signals: [] };

  const long = trend.dir === 'ALTA';
  const piv = pivots(h1, opt.pivot);
  // Extremo do impulso: último topo (em alta) ou último fundo (em baixa) confirmado
  const ext = [...piv].reverse().find((x) => x.type === (long ? 'H' : 'L'));
  if (!ext) return { snapshot, signals: [] };

  // Origem do impulso: menor mínima (ou maior máxima) nas 48h anteriores ao extremo
  const before = h1.slice(Math.max(0, ext.i - opt.impulseLookback), ext.i);
  if (!before.length) return { snapshot, signals: [] };
  const origin = long ? Math.min(...before.map((x) => x.low)) : Math.max(...before.map((x) => x.high));
  const range = Math.abs(ext.price - origin);
  if (range < opt.minImpulseAtr * a1) return { snapshot, signals: [] };

  // Setup ainda válido: depois do extremo, o preço não fez novo extremo nem rompeu a origem
  const after = h1.slice(ext.i + 1);
  if (long ? after.some((x) => x.high > ext.price || x.low < origin) : after.some((x) => x.low < ext.price || x.high > origin)) {
    return { snapshot, signals: [] };
  }

  const dir = long ? 1 : -1;
  const lv = (x) => ext.price - dir * x * range; // nível de retração
  const tol = 0.3 * a1;
  const srLevels = piv.filter((x) => x.i !== ext.i && x.i < ext.i).map((x) => x.price);

  // Gatilho no 15m: tocou o nível e fechou rejeitando (acima do nível e da máxima anterior)
  const rejected = long ? c.close > c.open && c.close > p.high : c.close < c.open && c.close < p.low;
  if (!rejected) return { snapshot, signals: [] };
  if (long ? c.low <= lv(opt.stopFib) : c.high >= lv(opt.stopFib)) return { snapshot, signals: [] };

  const x = [0.618, 0.5, 0.382].find((f) => (long
    ? c.low <= lv(f) + 0.1 * a1 && c.close > lv(f)
    : c.high >= lv(f) - 0.1 * a1 && c.close < lv(f)));
  if (x == null) return { snapshot, signals: [] };

  const entry = c.close;
  const stop = lv(opt.stopFib) - dir * 0.1 * a1;
  const target = lv(-opt.targetExt); // 0 = topo/fundo do impulso; 0,272 = extensão de 127,2%
  const risk = Math.abs(entry - stop), reward = Math.abs(target - entry);
  const targetPct = (reward / entry) * 100;
  if (reward / risk < opt.minRR || targetPct < opt.minTargetPct) return { snapshot, signals: [] };

  const confluence = srLevels.some((s) => Math.abs(s - lv(x)) <= tol);
  const body = (long ? c.close - c.low : c.high - c.close) / ((c.high - c.low) || 1);
  const reasons = [`Tendência diária de ${long ? 'alta' : 'baixa'}`, `Recuo até Fibonacci ${fmtPct(x)} do impulso de 1h`];
  let score = 50;
  if (confluence) { score += 20; reasons.push(`${long ? 'Suporte' : 'Resistência'} anterior no mesmo nível`); }
  if (x >= 0.5) { score += 10; reasons.push('Zona de ouro (50%–61,8%)'); }
  if (trend.strong) { score += 10; reasons.push('Média diária de 20 inclinada a favor'); }
  if (body > 0.6) { score += 10; reasons.push('Candle de 15m com rejeição forte'); }
  reasons.push(`Retorno/risco ${(reward / risk).toFixed(1).replace('.', ',')}x`);

  return {
    snapshot,
    signals: [{
      symbol, strategy: 'Fibonacci + S/R', side: long ? 'LONG' : 'SHORT', score: Math.min(100, score), reasons,
      entry, stop, target, targetPct, riskPct: (risk / entry) * 100,
      time: c.closeTime, setupId: `${long ? 'L' : 'S'}${ext.time}`, expireCandles: opt.expireCandles, fibLevel: x,
    }],
  };
}
