// Servidor HTTP: painel web, API de estado e stream em tempo real (SSE).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBinance, createMock } from './market.js';
import { createNotifier } from './notifier.js';
import { createAgent } from './agent.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Carrega .env simples (sem dependências)
try {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const env = process.env;
const cfg = {
  port: +(env.PORT || 8080),
  symbols: (env.SYMBOLS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  topN: +(env.TOP_N || 25),
  strategy: (env.STRATEGY || 'fib').toLowerCase() === 'classic' ? 'classic' : 'fib',
  interval: env.INTERVAL || '15m',
  scanEvery: Math.max(15, +(env.SCAN_EVERY || 60)),
  minScore: +(env.MIN_SCORE || 65),
  cooldownMin: +(env.COOLDOWN_MIN || 120),
  allowShort: env.ALLOW_SHORT !== '0',
  telegramToken: env.TELEGRAM_BOT_TOKEN,
  telegramChatId: env.TELEGRAM_CHAT_ID,
  discordWebhook: env.DISCORD_WEBHOOK_URL,
  password: env.DASHBOARD_PASSWORD,
  mock: env.MOCK === '1',
};

const dataDir = env.DATA_DIR || path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const market = cfg.mock ? createMock() : createBinance();
let agent;
const notifier = createNotifier(cfg, (m, l) => agent?.log(m, l));
agent = createAgent({ cfg, market, notifier, dataDir });

const clients = new Set();
const broadcast = (event, data) => {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
};
for (const ev of ['signal', 'update', 'scan', 'log']) agent.bus.on(ev, (d) => broadcast(ev, d));
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000).unref();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function authorized(req) {
  if (!cfg.password) return true;
  const h = req.headers.authorization || '';
  const [, b64] = h.split(' ');
  const pass = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
  return pass === cfg.password;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') return res.end('ok');
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Nexus"' });
    return res.end('Acesso restrito');
  }

  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url.pathname === '/api/state') {
    const { signals, market: mk, stats, status, logs } = agent.state;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ signals: signals.slice(0, 200), market: mk, stats, status, logs: logs.slice(0, 50) }));
  }

  if (url.pathname === '/api/test-alert' && req.method === 'POST') {
    await notifier.send('✅ *Nexus* conectado! Você receberá aqui os alertas de oportunidades.');
    agent.log(`Alerta de teste enviado (${notifier.channels.join(', ') || 'nenhum canal configurado'})`);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ channels: notifier.channels }));
  }

  const file = path.join(root, 'public', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(path.join(root, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

server.listen(cfg.port, () => {
  console.log(`\n  NEXUS // painel em http://localhost:${cfg.port}\n`);
  agent.start();
});

process.on('unhandledRejection', (e) => agent.log(`Erro inesperado: ${e?.message || e}`, 'error'));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { agent.stop(); server.close(); process.exit(0); });
