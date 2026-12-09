// O agente: varre o mercado em loop, detecta oportunidades, evita alertas
// repetidos, acompanha o resultado de cada sinal (alvo/stop) e notifica.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { analyze } from './strategies.js';
import { analyzeFib } from './fibonacci.js';
import { formatSignal, formatExit } from './notifier.js';
import { updatePositions, performance } from './positions.js';

const INTERVAL_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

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
  const interval = () => (cfg.strategy === 'fib' ? '15m · 1h · 1d' : cfg.interval);
  let running = false;
  const startedAt = Date.now();

  function computeStats() {
    state.stats = {
      total: state.signals.length,
      open: state.signals.filter((s) => s.status === 'ABERTO').length,
      last24h: state.signals.filter((s) => s.createdAt > Date.now() - 864e5).length,
      ...performance(state.signals),
    };
  }

  const EXIT_LOG = { ALVO: 'atingiu o ALVO ✅ hora de vender', STOP: 'atingiu o STOP ❌ hora de sair',
    SAIDA: 'sinal de SAÍDA ⚠️ o mercado virou', EXPIRADO: 'expirou ⏳', ZERO: 'voltou à entrada 🛡️ saída no zero a zero' };

  // Decide o momento de vender/sair de cada oportunidade aberta e avisa
  function trackOutcomes(symbol, candles, fresh) {
    for (const ev of updatePositions(state.signals, symbol, candles, fresh)) {
      const s = ev.signal;
      if (ev.type === 'protect') log(`${s.symbol}: andou a favor, mova o stop para a entrada 🛡️`, 'signal');
      else log(`${s.symbol} ${s.strategy}: ${EXIT_LOG[s.status === 'STOP' && s.protected ? 'ZERO' : s.status]} (${s.resultPct >= 0 ? '+' : ''}${s.resultPct.toFixed(2)}%)`, 'signal');
      bus.emit('update', s);
      notifier.send(formatExit(s, ev.type));
    }
  }

  function onCooldown(sig) {
    const limit = Date.now() - cfg.cooldownMin * 60_000;
    if (sig.setupId && state.signals.some((s) => s.symbol === sig.symbol && s.setupId === sig.setupId)) return true; // uma entrada por setup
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
        let candles, result;
        if (cfg.strategy === 'fib') {
          // 15m para a entrada, 1h para Fibonacci e S/R, diário para a tendência macro
          candles = await market.candles(symbol, '15m', 100);
          const h1 = await market.candles(symbol, '1h', 200);
          const d1 = await market.candles(symbol, '1d', 80);
          result = analyzeFib(symbol, candles, h1, d1);
        } else {
          candles = await market.candles(symbol, cfg.interval, 300);
          result = analyze(symbol, candles);
        }
        const { snapshot, signals } = result;
        trackOutcomes(symbol, candles, signals);
        if (snapshot) state.market[symbol] = { ...snapshot, ...tickers[symbol], spark: candles.slice(-48).map((c) => c.close) };

        for (const sig of signals) {
          if (sig.score < cfg.minScore || onCooldown(sig)) continue;
          if (!cfg.allowShort && sig.side === 'SHORT') continue;
          const full = { ...sig, id: `${symbol}-${sig.strategy}-${sig.time}`, createdAt: Date.now(), status: 'ABERTO', interval: interval() };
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
      source: market.name, interval: interval(), strategy: cfg.strategy === 'fib' ? 'Fibonacci + S/R' : 'Clássica', symbols: symbols.length, lastScan: Date.now(),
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
      log(`Agente iniciado — fonte: ${market.name}, estratégia ${cfg.strategy === 'fib' ? 'Fibonacci + S/R (15m · 1h · 1d)' : `clássica (${cfg.interval})`}, varredura a cada ${cfg.scanEvery}s`);
      if (!notifier.channels.length) log('Nenhum canal externo configurado (Telegram/Discord). Alertas só no painel.', 'warn');
      // Recarrega a lista de "top moedas" a cada 6h
      setInterval(() => { if (!cfg.symbols.length) symbols = []; }, 6 * 3600_000).unref();
      loop();
    },
    stop() { running = false; },
    intervalMs: INTERVAL_MS[cfg.interval] ?? 9e5,
  };
}
