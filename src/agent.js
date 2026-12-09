// O agente: varre o mercado em loop, detecta oportunidades, evita alertas
// repetidos, acompanha o resultado de cada sinal (alvo/stop) e notifica.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { analyze } from './strategies.js';
import { formatSignal } from './notifier.js';

const INTERVAL_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
const EXPIRE_CANDLES = 48;

export function createAgent({ cfg, market, notifier, dataDir }) {
  const bus = new EventEmitter();
  const file = path.join(dataDir, 'state.json');
  const state = { signals: [], market: {}, stats: {}, status: {}, logs: [] };

  try { Object.assign(state, { signals: JSON.parse(fs.readFileSync(file, 'utf8')).signals ?? [] }); } catch {}
  const save = () => fs.writeFile(file, JSON.stringify({ signals: state.signals.slice(0, 500) }), () => {});

  const log = (msg, level = 'info') => {
    const entry = { t: Date.now(), level, msg };
    state.logs.unshift(entry); state.logs.length = Math.min(state.logs.length, 100);
    console[level === 'error' ? 'error' : 'log'](`[${new Date().toISOString()}] ${msg}`);
    bus.emit('log', entry);
  };

  let symbols = [];
  let running = false;
  const startedAt = Date.now();

  function computeStats() {
    const closed = state.signals.filter((s) => s.status === 'ALVO' || s.status === 'STOP');
    const wins = closed.filter((s) => s.status === 'ALVO').length;
    state.stats = {
      total: state.signals.length,
      open: state.signals.filter((s) => s.status === 'ABERTO').length,
      wins, losses: closed.length - wins,
      winRate: closed.length ? (wins / closed.length) * 100 : null,
      last24h: state.signals.filter((s) => s.createdAt > Date.now() - 864e5).length,
    };
  }

  // Atualiza o resultado dos sinais em aberto com base nos candles posteriores
  function trackOutcomes(symbol, candles) {
    for (const s of state.signals) {
      if (s.symbol !== symbol || s.status !== 'ABERTO') continue;
      const after = candles.filter((c) => c.openTime > s.time);
      for (const c of after) {
        const hitStop = s.side === 'LONG' ? c.low <= s.stop : c.high >= s.stop;
        const hitTarget = s.side === 'LONG' ? c.high >= s.target : c.low <= s.target;
        if (hitStop) { s.status = 'STOP'; s.closedAt = c.closeTime; break; } // conservador: stop primeiro
        if (hitTarget) { s.status = 'ALVO'; s.closedAt = c.closeTime; break; }
      }
      if (s.status === 'ABERTO' && after.length >= EXPIRE_CANDLES) s.status = 'EXPIRADO';
      if (s.status !== 'ABERTO') {
        log(`${s.symbol} ${s.strategy}: ${s.status === 'ALVO' ? 'atingiu o ALVO ✅' : s.status === 'STOP' ? 'atingiu o STOP ❌' : 'expirou'}`);
        bus.emit('update', s);
      }
    }
  }

  function onCooldown(sig) {
    const limit = Date.now() - cfg.cooldownMin * 60_000;
    return state.signals.some((s) => s.symbol === sig.symbol && s.strategy === sig.strategy
      && s.side === sig.side && (s.createdAt > limit || s.time === sig.time));
  }

  async function scan() {
    const t0 = Date.now();
    if (!symbols.length || cfg.symbols.length === 0) {
      symbols = cfg.symbols.length ? cfg.symbols : await market.topSymbols(cfg.topN);
    }
    const tickers = await market.tickers(symbols);
    let found = 0, errors = 0;

    for (const symbol of symbols) {
      try {
        const candles = await market.candles(symbol, cfg.interval, 300);
        trackOutcomes(symbol, candles);
        const { snapshot, signals } = analyze(symbol, candles);
        if (snapshot) state.market[symbol] = { ...snapshot, ...tickers[symbol], spark: candles.slice(-48).map((c) => c.close) };

        for (const sig of signals) {
          if (sig.score < cfg.minScore || onCooldown(sig)) continue;
          if (!cfg.allowShort && sig.side === 'SHORT') continue;
          const full = { ...sig, id: `${symbol}-${sig.strategy}-${sig.time}`, createdAt: Date.now(), status: 'ABERTO', interval: cfg.interval };
          state.signals.unshift(full);
          found++;
          log(`OPORTUNIDADE ${full.side} ${symbol} (${full.strategy}, força ${full.score})`, 'signal');
          bus.emit('signal', full);
          notifier.send(formatSignal(full));
        }
      } catch (e) {
        errors++;
        log(`Erro em ${symbol}: ${e.message}`, 'error');
      }
    }

    computeStats();
    save();
    state.status = {
      source: market.name, interval: cfg.interval, symbols: symbols.length, lastScan: Date.now(),
      scanMs: Date.now() - t0, nextScan: Date.now() + cfg.scanEvery * 1000, startedAt,
      channels: notifier.channels, minScore: cfg.minScore, errors,
    };
    bus.emit('scan', { status: state.status, stats: state.stats, market: state.market });
    if (found === 0) log(`Varredura concluída: ${symbols.length} ativos, nenhuma oportunidade nova`);
  }

  async function loop() {
    if (!running) return;
    try { await scan(); } catch (e) { log(`Falha na varredura: ${e.message}`, 'error'); }
    setTimeout(loop, cfg.scanEvery * 1000);
  }

  computeStats();

  return {
    bus, state, log,
    start() {
      running = true;
      log(`Agente iniciado — fonte: ${market.name}, tempo gráfico ${cfg.interval}, varredura a cada ${cfg.scanEvery}s`);
      if (!notifier.channels.length) log('Nenhum canal externo configurado (Telegram/Discord). Alertas só no painel.', 'warn');
      // Recarrega a lista de "top moedas" a cada 6h
      setInterval(() => { if (!cfg.symbols.length) symbols = []; }, 6 * 3600_000).unref();
      loop();
    },
    stop() { running = false; },
    intervalMs: INTERVAL_MS[cfg.interval] ?? 9e5,
  };
}
