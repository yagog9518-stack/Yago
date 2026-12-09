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

const STABLE = /^(USDC|FDUSD|TUSD|BUSD|DAI|USDP|EUR|AEUR|USDE|XUSD|PAXG|WBTC)USDT$/;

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
  const series = {};
  const rand = (s) => () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const gen = (symbol) => {
    const rnd = rand([...symbol].reduce((a, c) => a + c.charCodeAt(0), 7) * 9973);
    let p = BASE[symbol] ?? 10;
    const out = [];
    const start = Date.now() - 300 * intervalMs;
    for (let i = 0; i < 300; i++) out.push(step(out, p, start + i * intervalMs, rnd)), (p = out[i].close);
    return { rnd, out };
  };
  function step(out, p, t, rnd) {
    const drift = Math.sin(out.length / 40) * 0.0012;
    const shock = (rnd() - 0.5) * 0.012 + (rnd() < 0.03 ? (rnd() - 0.4) * 0.05 : 0);
    const close = p * (1 + drift + shock);
    const hi = Math.max(p, close) * (1 + rnd() * 0.004);
    const lo = Math.min(p, close) * (1 - rnd() * 0.004);
    const volume = 1000 * (0.6 + rnd()) * (Math.abs(shock) > 0.015 ? 3.5 : 1);
    return { openTime: t, open: p, high: hi, low: lo, close, volume, closeTime: t + intervalMs - 1 };
  }
  const advance = (symbol) => {
    const s = (series[symbol] ??= gen(symbol));
    const lastC = s.out[s.out.length - 1];
    s.out.push(step(s.out, lastC.close, lastC.closeTime + 1, s.rnd));
    s.out.shift();
    return s.out;
  };
  return {
    name: 'Simulado',
    async topSymbols(n) { return Object.keys(BASE).slice(0, n); },
    async tickers(symbols) {
      return Object.fromEntries(symbols.map((sym) => {
        const s = (series[sym] ??= gen(sym)).out;
        const now = s[s.length - 1].close, ago = s[s.length - 97].close;
        return [sym, { price: now, change24h: ((now - ago) / ago) * 100, quoteVolume: 1e8 * (1 + s.length % 7) }];
      }));
    },
    async candles(symbol) { return advance(symbol).slice(); },
  };
}
