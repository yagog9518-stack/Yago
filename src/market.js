// Coleta de dados públicos da Binance (sem chave de API) com hosts de reserva,
// e um gerador de mercado simulado para testes offline (MOCK=1).

const HOSTS = [
  'https://api.binance.com',
  'https://data-api.binance.vision',
  'https://api1.binance.com',
  'https://api2.binance.com',
];
let hostIdx = 0;

async function get(path) {
  let lastErr;
  for (let n = 0; n < HOSTS.length; n++) {
    const host = HOSTS[(hostIdx + n) % HOSTS.length];
    try {
      const res = await fetch(host + path, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} em ${host}`);
      hostIdx = (hostIdx + n) % HOSTS.length; // fixa no host que funcionou
      return await res.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const parseKline = (k) => ({
  openTime: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4],
  volume: +k[5], closeTime: k[6],
});

const STABLE = /^(USDC|FDUSD|TUSD|BUSD|DAI|USDP|EUR|AEUR|USDE|XUSD|PAXG|WBTC|USD1|RLUSD|PYUSD|USDS|BFUSD|EURI|XAUT)USDT$/;

export function createBinance() {
  return {
    name: 'Binance',
    async topSymbols(n) {
      const all = await get('/api/v3/ticker/24hr');
      return all
        .filter((t) => t.symbol.endsWith('USDT') && !STABLE.test(t.symbol) && !/(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol))
        .sort((x, y) => +y.quoteVolume - +x.quoteVolume)
        .slice(0, n)
        .map((t) => t.symbol);
    },
    async tickers(symbols) {
      const q = encodeURIComponent(JSON.stringify(symbols));
      const all = await get(`/api/v3/ticker/24hr?symbols=${q}`);
      return Object.fromEntries(all.map((t) => [t.symbol, {
        price: +t.lastPrice, change24h: +t.priceChangePercent, quoteVolume: +t.quoteVolume,
      }]));
    },
    async candles(symbol, interval, limit = 300) {
      const raw = await get(`/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
      const now = Date.now();
      return raw.map(parseKline).filter((c) => c.closeTime < now); // só candles fechados
    },
  };
}

// --- Mercado simulado ------------------------------------------------------
const BASE = { BTCUSDT: 97000, ETHUSDT: 3600, SOLUSDT: 210, BNBUSDT: 690, XRPUSDT: 2.3, ADAUSDT: 1.05,
  DOGEUSDT: 0.39, AVAXUSDT: 48, LINKUSDT: 24, DOTUSDT: 8.6 };

export function createMock(intervalMs = 15 * 60_000) {
  const HIST = 6000; // ~62 dias de 15m, para haver gráfico diário suficiente
  const PERIOD = { '15m': intervalMs, '1h': 36e5, '1d': 864e5 };
  const series = {};
  const rand = (s) => () => ((s = (s * 16807) % 2147483647) / 2147483647);
  function step(out, p, t, rnd) {
    const drift = Math.sin(out.length / 400) * 0.0006 + Math.sin(out.length / 40) * 0.0008;
    const shock = (rnd() - 0.5) * 0.008 + (rnd() < 0.02 ? (rnd() - 0.45) * 0.03 : 0);
    const close = p * (1 + drift + shock);
    const hi = Math.max(p, close) * (1 + rnd() * 0.003);
    const lo = Math.min(p, close) * (1 - rnd() * 0.003);
    const volume = 1000 * (0.6 + rnd()) * (Math.abs(shock) > 0.01 ? 3.5 : 1);
    return { openTime: t, open: p, high: hi, low: lo, close, volume, closeTime: t + intervalMs - 1 };
  }
  const gen = (symbol) => {
    const rnd = rand([...symbol].reduce((a, c) => a + c.charCodeAt(0), 7) * 9973);
    let p = BASE[symbol] ?? 10;
    const out = [];
    const start = Math.floor((Date.now() - HIST * intervalMs) / intervalMs) * intervalMs;
    for (let i = 0; i < HIST; i++) { out.push(step(out, p, start + i * intervalMs, rnd)); p = out[i].close; }
    return { rnd, out };
  };
  const get = (symbol) => (series[symbol] ??= gen(symbol));
  const advance = (symbol) => {
    const s = get(symbol);
    const lastC = s.out[s.out.length - 1];
    s.out.push(step(s.out, lastC.close, lastC.closeTime + 1, s.rnd));
    s.out.shift();
  };
  const aggregate = (candles, period) => {
    const out = [];
    for (const c of candles) {
      const start = Math.floor(c.openTime / period) * period;
      let cur = out[out.length - 1];
      if (!cur || cur.openTime !== start) out.push(cur = { ...c, openTime: start, closeTime: start + period - 1, volume: 0 });
      cur.high = Math.max(cur.high, c.high); cur.low = Math.min(cur.low, c.low); cur.close = c.close; cur.volume += c.volume;
    }
    const lastClose = candles[candles.length - 1].closeTime;
    return out.filter((c) => c.closeTime <= lastClose); // só candles fechados
  };
  return {
    name: 'Simulado',
    async topSymbols(n) { return Object.keys(BASE).slice(0, n); },
    async tickers(symbols) {
      return Object.fromEntries(symbols.map((sym) => {
        const s = get(sym).out;
        const now = s[s.length - 1].close, ago = s[s.length - 97].close;
        return [sym, { price: now, change24h: ((now - ago) / ago) * 100, quoteVolume: 1e8 * (1 + s.length % 7) }];
      }));
    },
    // O 15m avança 1 candle por chamada; 1h e 1d são montados a partir dele
    async candles(symbol, interval = '15m', limit = 300) {
      if (interval === '15m' || !PERIOD[interval]) advance(symbol);
      const base = get(symbol).out;
      const data = interval === '15m' || !PERIOD[interval] ? base : aggregate(base, PERIOD[interval]);
      return data.slice(-limit).map((c) => ({ ...c }));
    },
  };
}
