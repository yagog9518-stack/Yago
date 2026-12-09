// Motor de estratégias: recebe candles fechados de um ativo e devolve os
// sinais encontrados, cada um com pontuação (0-100), entrada, stop e alvo.
import { ema, rsi, atr, bollinger, macd, sma, last } from './indicators.js';

const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));

export function analyze(symbol, candles) {
  if (candles.length < 210) return { snapshot: null, signals: [] };

  const close = candles.map((c) => c.close);
  const high = candles.map((c) => c.high);
  const low = candles.map((c) => c.low);
  const vol = candles.map((c) => c.volume);

  const e9 = ema(close, 9), e21 = ema(close, 21), e50 = ema(close, 50), e200 = ema(close, 200);
  const r = rsi(close, 14);
  const a = atr(high, low, close, 14);
  const bb = bollinger(close, 20, 2);
  const m = macd(close);
  const volAvg = sma(vol, 20);

  const price = last(close);
  const atrNow = last(a);
  const volRatio = last(vol) / last(volAvg, 1);
  const trendUp = price > last(e200) && last(e50) > last(e200);
  const trendDown = price < last(e200) && last(e50) < last(e200);
  const macdRising = last(m.hist) > last(m.hist, 1);
  const lastCandle = candles[candles.length - 1];
  const bullishCandle = lastCandle.close > lastCandle.open;
  const bearishCandle = lastCandle.close < lastCandle.open;

  const prevHigh20 = Math.max(...high.slice(-21, -1));
  const prevLow20 = Math.min(...low.slice(-21, -1));
  const widths = bb.width.slice(-120).filter((w) => !Number.isNaN(w));
  const sortedW = [...widths].sort((x, y) => x - y);
  const widthPct = sortedW.indexOf(last(bb.width, 1)) / Math.max(1, sortedW.length - 1);

  const snapshot = {
    symbol, price,
    rsi: last(r), atrPct: (atrNow / price) * 100,
    volRatio, trend: trendUp ? 'ALTA' : trendDown ? 'BAIXA' : 'LATERAL',
    macdHist: last(m.hist),
  };

  const signals = [];
  const push = (strategy, side, base, reasons, bonus) => {
    let score = base;
    for (const [cond, pts, why] of bonus) if (cond) { score += pts; reasons.push(why); }
    const dir = side === 'LONG' ? 1 : -1;
    signals.push({
      symbol, strategy, side, score: clamp(score), reasons,
      entry: price,
      stop: price - dir * 1.5 * atrNow,
      target: price + dir * 3 * atrNow,
      targetPct: ((3 * atrNow) / price) * 100,
      riskPct: ((1.5 * atrNow) / price) * 100,
      time: lastCandle.closeTime,
    });
  };

  // 1) Reversão de sobrevenda: RSI volta acima de 30
  if (last(r, 1) < 30 && last(r) >= 30) {
    push('Reversão RSI', 'LONG', 50, [`RSI saiu da sobrevenda (${last(r).toFixed(1)})`], [
      [trendUp, 15, 'Tendência maior de alta (EMA200)'],
      [bullishCandle, 8, 'Candle de força compradora'],
      [volRatio > 1.5, 10, `Volume ${volRatio.toFixed(1)}x a média`],
      [macdRising, 7, 'MACD ganhando força'],
      [low.slice(-3).some((l, i) => l <= bb.lower.slice(-3)[i]), 5, 'Tocou a banda inferior de Bollinger'],
    ]);
  }
  if (last(r, 1) > 70 && last(r) <= 70) {
    push('Reversão RSI', 'SHORT', 50, [`RSI saiu da sobrecompra (${last(r).toFixed(1)})`], [
      [trendDown, 15, 'Tendência maior de baixa (EMA200)'],
      [bearishCandle, 8, 'Candle de força vendedora'],
      [volRatio > 1.5, 10, `Volume ${volRatio.toFixed(1)}x a média`],
      [!macdRising, 7, 'MACD perdendo força'],
    ]);
  }

  // 2) Cruzamento de médias 9/21 a favor da tendência
  if (last(e9, 1) <= last(e21, 1) && last(e9) > last(e21)) {
    push('Cruzamento EMA 9/21', 'LONG', 45, ['EMA9 cruzou acima da EMA21'], [
      [price > last(e50), 10, 'Preço acima da EMA50'],
      [trendUp, 15, 'Tendência maior de alta (EMA200)'],
      [last(m.hist) > 0, 8, 'MACD positivo'],
      [volRatio > 1.3, 8, `Volume ${volRatio.toFixed(1)}x a média`],
      [last(r) > 50 && last(r) < 68, 6, 'RSI com espaço para subir'],
    ]);
  }
  if (last(e9, 1) >= last(e21, 1) && last(e9) < last(e21)) {
    push('Cruzamento EMA 9/21', 'SHORT', 45, ['EMA9 cruzou abaixo da EMA21'], [
      [price < last(e50), 10, 'Preço abaixo da EMA50'],
      [trendDown, 15, 'Tendência maior de baixa (EMA200)'],
      [last(m.hist) < 0, 8, 'MACD negativo'],
      [volRatio > 1.3, 8, `Volume ${volRatio.toFixed(1)}x a média`],
    ]);
  }

  // 3) Rompimento de máxima/mínima de 20 períodos com volume
  if (price > prevHigh20 && volRatio > 1.8) {
    push('Rompimento c/ volume', 'LONG', 55, [`Rompeu a máxima de 20 períodos com volume ${volRatio.toFixed(1)}x`], [
      [trendUp, 12, 'Tendência maior de alta (EMA200)'],
      [volRatio > 3, 10, 'Volume explosivo (>3x)'],
      [last(r) < 75, 6, 'RSI ainda não esticado'],
      [bullishCandle && (lastCandle.close - lastCandle.low) / (lastCandle.high - lastCandle.low || 1) > 0.7, 7, 'Fechou perto da máxima'],
    ]);
  }
  if (price < prevLow20 && volRatio > 1.8) {
    push('Rompimento c/ volume', 'SHORT', 55, [`Perdeu a mínima de 20 períodos com volume ${volRatio.toFixed(1)}x`], [
      [trendDown, 12, 'Tendência maior de baixa (EMA200)'],
      [volRatio > 3, 10, 'Volume explosivo (>3x)'],
      [last(r) > 25, 6, 'RSI ainda não esticado'],
    ]);
  }

  // 4) Squeeze de Bollinger: compressão de volatilidade seguida de expansão
  if (widthPct >= 0 && widthPct <= 0.15) {
    if (price > last(bb.upper)) {
      push('Squeeze Bollinger', 'LONG', 55, ['Volatilidade comprimida rompendo para cima'], [
        [trendUp, 12, 'Tendência maior de alta (EMA200)'],
        [volRatio > 1.5, 10, `Volume ${volRatio.toFixed(1)}x a média`],
        [last(m.hist) > 0, 6, 'MACD positivo'],
      ]);
    } else if (price < last(bb.lower)) {
      push('Squeeze Bollinger', 'SHORT', 55, ['Volatilidade comprimida rompendo para baixo'], [
        [trendDown, 12, 'Tendência maior de baixa (EMA200)'],
        [volRatio > 1.5, 10, `Volume ${volRatio.toFixed(1)}x a média`],
        [last(m.hist) < 0, 6, 'MACD negativo'],
      ]);
    }
  }

  return { snapshot, signals };
}
