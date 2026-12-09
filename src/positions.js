// Acompanha cada oportunidade aberta candle a candle e decide o momento de sair:
//  - ALVO      preço chegou no alvo (realizar lucro)
//  - STOP      preço chegou no stop (limitar perda, ou sair no zero a zero se protegido)
//  - SAIDA     surgiu um sinal contrário antes do alvo (mercado virou)
//  - EXPIRADO  nada aconteceu dentro do prazo
// e avisa para proteger (stop na entrada) quando o preço anda 1x o risco a favor.

export const EXPIRE_CANDLES = 48;
export const EXIT_MIN_SCORE = 55;

export const resultPct = (s, price) => ((price - s.entry) / s.entry) * 100 * (s.side === 'LONG' ? 1 : -1);

// signals: lista de oportunidades (é alterada no lugar)
// fresh:   sinais detectados agora para este ativo (de qualquer lado)
// Retorna eventos [{ type: 'protect' | 'close', signal }]
export function updatePositions(signals, symbol, candles, fresh = []) {
  const events = [];
  const lastClose = candles[candles.length - 1]?.close;

  for (const s of signals) {
    if (s.symbol !== symbol || s.status !== 'ABERTO') continue;
    const long = s.side === 'LONG';
    const risk = (s.entry * s.riskPct) / 100;
    const close = (status, price, at, reason) => {
      Object.assign(s, { status, exitPrice: price, resultPct: resultPct(s, price), closedAt: at, exitReason: reason });
      events.push({ type: 'close', signal: s });
    };

    for (const c of candles) {
      if (c.openTime <= s.time || c.openTime <= (s.checkedUntil ?? 0)) continue;
      s.checkedUntil = c.openTime;
      s.candlesSeen = (s.candlesSeen ?? 0) + 1;

      // conservador: se o candle tocou stop e alvo, considera o stop
      if (long ? c.low <= s.stop : c.high >= s.stop) {
        close('STOP', s.stop, c.closeTime, s.protected ? 'Stop na entrada (zero a zero)' : 'Stop atingido');
        break;
      }
      if (long ? c.high >= s.target : c.low <= s.target) {
        close('ALVO', s.target, c.closeTime, 'Alvo atingido');
        break;
      }
      if (!s.protected && (long ? c.high >= s.entry + risk : c.low <= s.entry - risk)) {
        s.protected = true;
        s.stop = s.entry;
        events.push({ type: 'protect', signal: s });
      }
      if (s.candlesSeen >= (s.expireCandles ?? EXPIRE_CANDLES)) {
        close('EXPIRADO', c.close, c.closeTime, `Sem alvo nem stop em ${s.expireCandles ?? EXPIRE_CANDLES} candles`);
        break;
      }
    }

    if (s.status !== 'ABERTO') continue;
    const opposite = fresh.find((f) => f.side !== s.side && f.time > s.time && f.score >= EXIT_MIN_SCORE);
    if (opposite) close('SAIDA', lastClose, opposite.time, `${opposite.strategy}: ${opposite.reasons[0]}`);
  }
  return events;
}

// Estatísticas de desempenho das oportunidades encerradas
export function performance(signals) {
  const closed = signals.filter((s) => s.status !== 'ABERTO').map((s) => s.resultPct
    ?? (s.status === 'ALVO' ? s.targetPct : s.status === 'STOP' ? -s.riskPct : 0));
  const wins = closed.filter((r) => r > 0.05).length;
  const losses = closed.filter((r) => r < -0.05).length;
  return {
    wins, losses, even: closed.length - wins - losses,
    winRate: wins + losses ? (wins / (wins + losses)) * 100 : null,
    totalPct: closed.reduce((a, b) => a + b, 0),
  };
}
