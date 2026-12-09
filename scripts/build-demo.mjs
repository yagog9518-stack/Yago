// Gera docs/demo.html: o painel completo rodando 100% no navegador, com o
// motor de estratégias real e mercado simulado (não precisa de servidor).
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const strip = (src) => src.replace(/^import .*$/gm, '').replace(/^export /gm, '');

const engine = [read('src/indicators.js'), read('src/strategies.js'), read('src/market.js'), read('src/positions.js'), read('src/fibonacci.js')].map(strip).join('\n');

const shim = `
// ---- Agente rodando no navegador (modo demonstração) ----
const DEMO = { scanMs: 3000, minScore: 60, cooldownCandles: 8, interval: '15m · 1h · 1d' };
const market = createMock();
const listeners = {};
const emit = (ev, data) => (listeners[ev] || []).forEach((fn) => fn({ data: JSON.stringify(data) }));
const st = { signals: [], market: {}, stats: {}, status: {}, logs: [] };
const startedAt = Date.now();
let symbols = [];
const log = (msg, level = 'info') => { const e = { t: Date.now(), level, msg }; st.logs.unshift(e); st.logs.length = Math.min(st.logs.length, 60); emit('log', e); };
function stats() {
  st.stats = { total: st.signals.length, open: st.signals.filter((s) => s.status === 'ABERTO').length,
    last24h: st.signals.length, ...performance(st.signals) };
}
const EXIT_LOG = { ALVO: 'atingiu o ALVO ✅ hora de vender', STOP: 'atingiu o STOP ❌ hora de sair', SAIDA: 'sinal de SAÍDA ⚠️ o mercado virou', EXPIRADO: 'expirou ⏳', ZERO: 'voltou à entrada 🛡️ saída no zero a zero' };
async function scan() {
  if (!symbols.length) symbols = await market.topSymbols(10);
  const tickers = await market.tickers(symbols);
  let found = 0;
  for (const symbol of symbols) {
    const candles = await market.candles(symbol, '15m', 100);
    const h1 = await market.candles(symbol, '1h', 200), d1 = await market.candles(symbol, '1d', 80);
    const candleMs = candles[1].openTime - candles[0].openTime;
    const { snapshot, signals } = analyzeFib(symbol, candles, h1, d1);
    for (const ev of updatePositions(st.signals, symbol, candles, signals)) {
      const s = ev.signal;
      log(ev.type === 'protect' ? s.symbol + ': andou a favor, mova o stop para a entrada 🛡️'
        : s.symbol + ' ' + s.strategy + ': ' + EXIT_LOG[s.status === 'STOP' && s.protected ? 'ZERO' : s.status] + ' (' + (s.resultPct >= 0 ? '+' : '') + s.resultPct.toFixed(2) + '%)', 'signal');
      emit('update', s);
    }
    if (snapshot) st.market[symbol] = { ...snapshot, ...tickers[symbol], spark: candles.slice(-48).map((c) => c.close) };
    for (const sig of signals) {
      if (sig.score < DEMO.minScore) continue;
      if (st.signals.some((s) => s.symbol === sig.symbol && s.setupId === sig.setupId)) continue;
      if (st.signals.some((s) => s.symbol === sig.symbol && s.strategy === sig.strategy && s.side === sig.side && sig.time - s.time < DEMO.cooldownCandles * candleMs)) continue;
      const full = { ...sig, id: symbol + '-' + sig.strategy + '-' + sig.time, createdAt: Date.now(), status: 'ABERTO', interval: DEMO.interval };
      st.signals.unshift(full); found++;
      log('OPORTUNIDADE ' + full.side + ' ' + symbol + ' (' + full.strategy + ', força ' + full.score + ')', 'signal');
      emit('signal', full);
    }
  }
  stats();
  st.status = { source: 'Simulado (demo)', interval: DEMO.interval, strategy: 'Fibonacci + S/R', symbols: symbols.length, lastScan: Date.now(), scanMs: 1,
    nextScan: Date.now() + DEMO.scanMs, startedAt, channels: [], minScore: DEMO.minScore };
  emit('scan', { status: st.status, stats: st.stats, market: st.market });
  if (!found) log('Varredura concluída: ' + symbols.length + ' ativos, nenhuma oportunidade nova');
}
window.EventSource = class { constructor() { setTimeout(() => this.onopen?.(), 0); }
  addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); } };
window.fetch = async (url) => ({ json: async () => url === '/api/test-alert' ? { channels: [] }
  : structuredClone({ signals: st.signals, market: st.market, stats: st.stats, status: st.status, logs: st.logs }) });
window.alert = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 4000); };
// Pré-aquece: simula algumas horas de mercado para o painel já abrir com histórico
(async () => { for (let i = 0; i < 400; i++) await scan(); log('Modo demonstração: mercado simulado, avançando 1 candle de 15 min a cada 3 s', 'warn'); setInterval(scan, DEMO.scanMs); })();
`;

let html = read('public/index.html');
const css = read('public/style.css') + `
.demo-bar { text-align: center; font-size: 12.5px; padding: 8px 16px; color: #ffe2a8; background: rgba(255, 198, 92, 0.1); border-bottom: 1px solid rgba(255, 198, 92, 0.3); }
#toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 20px); opacity: 0; transition: .3s; max-width: 90vw;
  padding: 12px 18px; border-radius: 12px; background: #0d1321; border: 1px solid var(--line-2); font-size: 13px; z-index: 20; pointer-events: none; }
#toast.show { opacity: 1; transform: translate(-50%, 0); }
@media (prefers-reduced-motion: reduce) { .core, .pill.on i, .sig.new { animation: none; } }`;
html = html
  .replace('<title>NEXUS · Agente Cripto</title>', '<title>NEXUS · Agente Cripto</title>\n  <meta name="claude:search" content="Painel de um agente que monitora criptomoedas e mostra oportunidades de compra e venda com entrada, alvo e stop. Visual escuro e futurista com radar de mercado, pontuação de força e registro de atividade. Esta é uma demonstração com mercado simulado, parecida com um terminal de trading ou screener de sinais." />')
  .replace('<link rel="stylesheet" href="/style.css" />', `<style>\n${css}\n</style>`)
  .replace('<body>', '<body>\n  <div class="demo-bar">Demonstração com mercado simulado. A versão real roda no seu servidor com dados da Binance e alerta no Telegram.</div>\n  <div id="toast"></div>')
  .replace('<script src="/app.js"></script>', `<script>\n{\n${engine}\n${shim}\n${read('public/app.js')}\n}\n</script>`);
fs.mkdirSync(new URL('../docs/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../docs/demo.html', import.meta.url), html);
console.log('docs/demo.html gerado (' + (html.length / 1024).toFixed(0) + ' KB)');
