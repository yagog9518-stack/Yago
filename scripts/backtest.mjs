// Backtest: roda o agente sobre o histórico real da Binance, candle a candle,
// com o mesmo código de estratégias e de saídas usado ao vivo.
//
// Uso:  node scripts/backtest.mjs [--strategy classic|fib] [--months 12] [--interval 15m]
//       [--fee 0.1] [--symbols BTCUSDT,ETHUSDT] [--data data/history] [--out docs/backtest.json]
// --strategy fib usa candles de 15m e monta os gráficos de 1h e diário a partir deles.
// Baixa os arquivos mensais de data.binance.vision na primeira execução.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { analyze } from '../src/strategies.js';
import { updatePositions } from '../src/positions.js';
import { analyzeFib, aggregate, FIB } from '../src/fibonacci.js';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const SYMBOLS = arg('symbols', 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,ADAUSDT,DOGEUSDT,AVAXUSDT,LINKUSDT,DOTUSDT').split(',');
const MONTHS = +arg('months', 12);
const STRATEGY = arg('strategy', 'classic');
const FIB_OPT = { ...FIB, stopFib: +arg('fib-stop', FIB.stopFib), targetExt: +arg('fib-target', FIB.targetExt) };
const INTERVAL = STRATEGY === 'fib' ? '15m' : arg('interval', '15m');
const FEE = +arg('fee', 0.1); // % por ordem (entrada + saída = 2x)
const DATA = arg('data', 'data/history');
const OUT = arg('out', 'docs/backtest.json');
const THRESHOLDS = [55, 60, 65, 70, 75, 80];
const LOOKBACK = 300;
const IV_MIN = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440 }[INTERVAL];
const COOLDOWN_CANDLES = Math.max(1, Math.ceil(120 / IV_MIN)); // 120 min, como no agente

// --- dados ---------------------------------------------------------------
function months(n) {
  const out = [], d = new Date();
  d.setUTCDate(1);
  for (let i = n; i >= 1; i--) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function unzipSingle(buf) {
  // zip com um único arquivo: lê o cabeçalho local e descompacta (deflate)
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('zip inválido');
  const method = buf.readUInt16LE(8), nameLen = buf.readUInt16LE(26), extraLen = buf.readUInt16LE(28);
  const data = buf.subarray(30 + nameLen + extraLen);
  return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
}

async function loadCsv(symbol, month) {
  fs.mkdirSync(DATA, { recursive: true });
  const base = path.join(DATA, `${symbol}-${INTERVAL}-${month}`);
  if (fs.existsSync(base + '.csv')) return fs.readFileSync(base + '.csv', 'utf8');
  if (!fs.existsSync(base + '.zip')) {
    const url = `https://data.binance.vision/data/spot/monthly/klines/${symbol}/${INTERVAL}/${symbol}-${INTERVAL}-${month}.zip`;
    const res = await fetch(url);
    if (res.status === 404) return ''; // moeda ainda não listada nesse mês
    if (!res.ok) throw new Error(`HTTP ${res.status} ao baixar ${url}`);
    fs.writeFileSync(base + '.zip', Buffer.from(await res.arrayBuffer()));
  }
  return unzipSingle(fs.readFileSync(base + '.zip'));
}

const ms = (t) => (t > 1e14 ? Math.floor(t / 1000) : t); // desde 2025 a Binance usa microssegundos

async function candlesFor(symbol) {
  const rows = [];
  for (const m of months(MONTHS)) {
    for (const line of (await loadCsv(symbol, m)).split('\n')) {
      const f = line.split(',');
      if (f.length < 7 || Number.isNaN(+f[0])) continue;
      rows.push({ openTime: ms(+f[0]), open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: +f[5], closeTime: ms(+f[6]) });
    }
  }
  return rows.sort((a, b) => a.openTime - b.openTime);
}

// --- simulação -----------------------------------------------------------
function simulate(symbol, candles, fresh, minScore) {
  const open = [], done = [];
  const lastTaken = {}, setups = new Set();
  for (let i = LOOKBACK; i <= candles.length; i++) {
    const sigs = fresh[i] || [];
    if (open.length) {
      updatePositions(open, symbol, candles.slice(i - 3, i), sigs);
      for (let k = open.length - 1; k >= 0; k--) if (open[k].status !== 'ABERTO') done.push(...open.splice(k, 1));
    }
    for (const s of sigs) {
      if (s.score < minScore) continue;
      if (s.setupId) { if (setups.has(s.setupId)) continue; setups.add(s.setupId); } // uma entrada por setup
      const key = s.strategy + s.side;
      if (lastTaken[key] != null && i - lastTaken[key] < COOLDOWN_CANDLES) continue;
      lastTaken[key] = i;
      open.push({ ...s, status: 'ABERTO' });
    }
  }
  return done.map((s) => ({
    symbol, strategy: s.strategy, side: s.side, score: s.score, status: s.status,
    entryTime: s.time, exitTime: s.closedAt, gross: s.resultPct, net: s.resultPct - 2 * FEE,
  }));
}

function metrics(trades) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const wins = trades.filter((t) => t.net > 0);
  const gain = wins.reduce((a, t) => a + t.net, 0);
  const loss = -trades.filter((t) => t.net <= 0).reduce((a, t) => a + t.net, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    eq += t.net; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak);
  }
  return {
    n, winRate: (wins.length / n) * 100, avg: (gain - loss) / n, total: gain - loss,
    profitFactor: loss ? gain / loss : null, maxDD: dd,
    hours: trades.reduce((a, t) => a + (t.exitTime - t.entryTime), 0) / n / 36e5,
    exits: Object.fromEntries(['ALVO', 'STOP', 'SAIDA', 'EXPIRADO'].map((k) => [k, trades.filter((t) => t.status === k).length])),
  };
}

const groupBy = (arr, fn) => arr.reduce((m, x) => ((m[fn(x)] ??= []).push(x), m), {});

// --- execução ------------------------------------------------------------
const t0 = Date.now();
const all = {};
const period = { from: Infinity, to: 0 };
const buyHold = {};

for (const symbol of SYMBOLS) {
  const candles = await candlesFor(symbol);
  period.from = Math.min(period.from, candles[0].openTime);
  period.to = Math.max(period.to, candles.at(-1).closeTime);
  buyHold[symbol] = ((candles.at(-1).close - candles[0].open) / candles[0].open) * 100;
  const fresh = [];
  if (STRATEGY === 'fib') {
    // gráficos de 1h e diário montados a partir do 15m; só entram candles já fechados
    const h1 = aggregate(candles, 36e5), d1 = aggregate(candles, 864e5);
    let hj = 0, dj = 0;
    for (let i = LOOKBACK; i <= candles.length; i++) {
      const now = candles[i - 1].closeTime;
      while (hj < h1.length && h1[hj].closeTime <= now) hj++;
      while (dj < d1.length && d1[dj].closeTime <= now) dj++;
      const { signals } = analyzeFib(symbol, candles.slice(i - 30, i), h1.slice(Math.max(0, hj - 200), hj), d1.slice(Math.max(0, dj - 80), dj), FIB_OPT);
      if (signals.length) fresh[i] = signals;
    }
  } else {
    for (let i = LOOKBACK; i <= candles.length; i++) {
      const { signals } = analyze(symbol, candles.slice(i - LOOKBACK, i));
      if (signals.length) fresh[i] = signals;
    }
  }
  for (const th of THRESHOLDS) (all[th] ??= []).push(...simulate(symbol, candles, fresh, th));
  process.stderr.write(`${symbol}: ${candles.length} candles (${((Date.now() - t0) / 1000).toFixed(0)}s)\n`);
}

const mid = (period.from + period.to) / 2;
const report = {
  generatedAt: new Date().toISOString(), interval: INTERVAL, feePct: FEE, symbols: SYMBOLS,
  from: new Date(period.from).toISOString(), to: new Date(period.to).toISOString(), buyHold,
  byThreshold: {},
};
for (const th of THRESHOLDS) {
  const tr = all[th];
  const bySide = groupBy(tr, (t) => t.side);
  report.byThreshold[th] = {
    all: metrics(tr),
    side: Object.fromEntries(Object.entries(bySide).map(([k, v]) => [k, metrics(v)])),
    strategy: Object.fromEntries(Object.entries(groupBy(tr, (t) => `${t.strategy}|${t.side}`)).map(([k, v]) => [k, {
      ...metrics(v),
      h1: metrics(v.filter((t) => t.entryTime < mid)), h2: metrics(v.filter((t) => t.entryTime >= mid)),
      years: Object.fromEntries(Object.entries(groupBy(v, (t) => new Date(t.entryTime).getUTCFullYear())).map(([y, w]) => [y, metrics(w)])),
    }])),
    symbol: Object.fromEntries(Object.entries(groupBy(tr.filter((t) => t.side === 'LONG'), (t) => t.symbol)).map(([k, v]) => [k, metrics(v)])),
    equity: [...tr].sort((a, b) => a.exitTime - b.exitTime).map((t) => [t.exitTime, t.net, t.side, t.strategy]),
  };
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report));

// resumo no terminal
const f = (x, d = 2) => (x == null ? '—' : x.toFixed(d));
console.log(`\nBacktest [${STRATEGY}] ${report.from.slice(0, 10)} → ${report.to.slice(0, 10)} · ${INTERVAL} · taxa ${FEE}%/ordem · ${SYMBOLS.length} moedas\n`);
console.log('Nota mín | Lado  | Operações | Acerto | Média/op | Soma    | Fator lucro | Pior queda');
for (const th of THRESHOLDS) {
  for (const [side, m] of Object.entries(report.byThreshold[th].side)) {
    console.log(`${String(th).padEnd(8)} | ${side.padEnd(5)} | ${String(m.n).padStart(9)} | ${f(m.winRate, 1).padStart(5)}% | ${f(m.avg).padStart(7)}% | ${f(m.total, 1).padStart(6)}% | ${f(m.profitFactor).padStart(11)} | ${f(m.maxDD, 1).padStart(8)}%`);
  }
}
console.log('\nPor estratégia (nota mín 65):');
for (const [k, m] of Object.entries(report.byThreshold[65].strategy).sort()) {
  console.log(`  ${k.padEnd(28)} n=${String(m.n).padStart(4)} acerto=${f(m.winRate, 1)}% média=${f(m.avg)}% soma=${f(m.total, 1)}% FL=${f(m.profitFactor)}`);
  console.log(`  ${''.padEnd(28)} por ano: ${Object.entries(m.years).map(([y, w]) => `${y} ${f(w.total, 0)}%`).join(' · ')}`);
}
console.log('\nAno a ano (todas as estratégias, nota mín 65):');
for (const side of ['LONG', 'SHORT']) {
  const tr = all[65].filter((t) => t.side === side);
  console.log(`  ${side.padEnd(5)} ` + Object.entries(groupBy(tr, (t) => new Date(t.entryTime).getUTCFullYear())).map(([y, w]) => `${y} ${f(metrics(w).total, 0)}%`).join(' · '));
}
console.log('\nComprar e segurar no período:', Object.entries(buyHold).map(([k, v]) => `${k.replace('USDT', '')} ${f(v, 0)}%`).join(' · '));
console.log(`\nTempo: ${((Date.now() - t0) / 1000).toFixed(0)}s · resultado em ${OUT}`);
