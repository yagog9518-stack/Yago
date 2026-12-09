const $ = (id) => document.getElementById(id);
let state = { signals: [], market: {}, stats: {}, status: {}, logs: [] };
let filter = 'all';
const seen = new Set();
const STATUS = { ABERTO: 'ABERTA', ALVO: 'ALVO ✓', STOP: 'STOP', SAIDA: 'SAÍDA', EXPIRADO: 'EXPIRADA' };

const fmt = (n) => {
  if (!Number.isFinite(n)) return '—';
  const d = n >= 1000 ? 2 : n >= 1 ? 4 : n >= 0.01 ? 5 : 8;
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: d });
};
const ago = (t) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return `há ${Math.floor(s / 86400)} d`;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pair = (s) => s.replace(/USDT$/, '<span style="color:var(--muted);font-weight:400">/USDT</span>');

function spark(values, up) {
  if (!values?.length) return '';
  const w = 80, h = 24, min = Math.min(...values), max = Math.max(...values), rng = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - ((v - min) / rng) * h).toFixed(1)}`).join(' ');
  return `<svg class="spark" width="${w}" height="${h}"><polyline fill="none" stroke="${up ? 'var(--up)' : 'var(--down)'}" stroke-width="1.4" points="${pts}"/></svg>`;
}

function renderSignals() {
  const list = state.signals.filter((s) =>
    filter === 'all' ? true : filter === 'ABERTO' ? s.status === 'ABERTO' : s.side === filter);
  if (!list.length) {
    $('signals').innerHTML = '<div class="empty">Nenhuma oportunidade neste filtro ainda. O agente continua varrendo o mercado.</div>';
    return;
  }
  $('signals').innerHTML = list.slice(0, 80).map((s) => {
    const long = s.side === 'LONG';
    const isNew = !seen.has(s.id) && Date.now() - s.createdAt < 10_000;
    seen.add(s.id);
    return `<article class="sig ${long ? '' : 'short'} ${isNew ? 'new' : ''}">
      <div class="sig-h">
        <span class="sym">${pair(esc(s.symbol))}</span>
        <span class="side-tag">${long ? '▲ COMPRA' : '▼ VENDA'}</span>
        <span class="strat">${esc(s.strategy)} · ${esc(s.interval || '')}</span>
        <span class="st ${s.status}">${STATUS[s.status] || s.status}</span>${s.protected && s.status === 'ABERTO' ? '<span class="st prot">🛡 PROTEGIDA</span>' : ''}
        <span class="when mono">${ago(s.createdAt)}</span>
      </div>
      <div class="score"><div class="bar"><i style="width:${s.score}%"></i></div><span class="mono">${s.score}/100</span></div>
      <div class="levels mono">
        <div><label>Entrada</label><b>${fmt(s.entry)}</b></div>
        <div><label>Alvo</label><b class="up">${fmt(s.target)}</b><em class="up">${long ? '+' : '−'}${s.targetPct.toFixed(2)}%</em></div>
        <div><label>Stop</label><b class="down">${fmt(s.stop)}</b>${s.protected ? '<em>na entrada</em>' : `<em class="down">${long ? '−' : '+'}${s.riskPct.toFixed(2)}%</em>`}</div>
      </div>
      ${s.status !== 'ABERTO' && s.resultPct != null ? `<div class="exit ${s.resultPct >= 0 ? 'up' : 'down'}"><b>${long ? 'Venda' : 'Recompra'} em ${fmt(s.exitPrice)} · ${s.resultPct >= 0 ? '+' : ''}${s.resultPct.toFixed(2)}%</b><span>${esc(s.exitReason || '')}</span></div>` : ''}
      <div class="reasons">${s.reasons.map((r) => `<span>${esc(r)}</span>`).join('')}</div>
    </article>`;
  }).join('');
}

function renderMarket() {
  const rows = Object.values(state.market).sort((a, b) => (b.quoteVolume || 0) - (a.quoteVolume || 0));
  $('market').innerHTML = rows.map((m) => {
    const ch = m.change24h ?? 0;
    const rsiCls = m.rsi >= 70 ? 'rsi-hot' : m.rsi <= 30 ? 'rsi-cold' : '';
    return `<tr>
      <td><b>${pair(esc(m.symbol))}</b></td>
      <td class="num">${fmt(m.price)}</td>
      <td class="num ${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%</td>
      <td class="num ${rsiCls}">${m.rsi?.toFixed(0) ?? '—'}</td>
      <td><span class="trend ${m.trend}">${m.trend}</span></td>
      <td>${spark(m.spark, (m.spark?.at(-1) ?? 0) >= (m.spark?.[0] ?? 0))}</td>
    </tr>`;
  }).join('');
}

function renderKpis() {
  const { stats: k = {}, status: st = {} } = state;
  $('kSymbols').textContent = st.symbols ?? '—';
  $('kSource').textContent = st.source ? `fonte: ${st.source}` : '—';
  $('k24').textContent = k.last24h ?? '—';
  $('kOpen').textContent = `${k.open ?? 0} em aberto · ${k.total ?? 0} no total`;
  $('kWin').textContent = k.winRate == null ? '—' : `${k.winRate.toFixed(0)}%`;
  $('kWL').textContent = `${k.wins ?? 0} ganhos · ${k.losses ?? 0} perdas · ${k.totalPct == null ? '—' : (k.totalPct >= 0 ? '+' : '') + k.totalPct.toFixed(1) + '% somado'}`;
  $('kScan').textContent = st.lastScan ? `última há ${Math.round((Date.now() - st.lastScan) / 1000)}s · ${st.scanMs} ms` : 'aguardando';
  $('tf').textContent = st.interval ? `${st.strategy ? st.strategy + ' · ' : ''}${st.interval}` : '';
  $('meta').textContent = st.channels ? `alertas: ${['painel', ...st.channels].join(' · ')} · força mín. ${st.minScore}` : '—';
}

function renderLogs() {
  $('logs').innerHTML = state.logs.slice(0, 50).map((l) =>
    `<li class="${l.level}"><time>${new Date(l.t).toLocaleTimeString('pt-BR')}</time><span>${esc(l.msg)}</span></li>`).join('');
}

setInterval(() => {
  const n = state.status.nextScan;
  if (n) { const s = Math.max(0, Math.round((n - Date.now()) / 1000)); $('kNext').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
  if (state.status.lastScan) renderKpis();
}, 1000);

// Alertas no navegador + som
function beep(up) {
  try {
    const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = up ? 880 : 440; o.type = 'sine';
    g.gain.setValueAtTime(0.15, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.5);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.5);
  } catch {}
}
function notify(s) {
  beep(s.side === 'LONG');
  if (window.Notification?.permission === 'granted') {
    new Notification(`${s.side === 'LONG' ? '🟢 COMPRA' : '🔴 VENDA'} ${s.symbol} · força ${s.score}`, {
      body: `${s.strategy}\nEntrada ${fmt(s.entry)} · Alvo ${fmt(s.target)} · Stop ${fmt(s.stop)}`, tag: s.id,
    });
  }
}
function updateNotifyBtn() {
  const p = window.Notification?.permission;
  $('notifyBtn').textContent = p === 'granted' ? '🔔 Ativas' : '🔔 Notificações';
}
$('notifyBtn').onclick = async () => {
  try { await window.Notification.requestPermission(); } catch { alert('Este navegador não permite notificações aqui.'); }
  updateNotifyBtn();
};
$('testBtn').onclick = async () => {
  const r = await fetch('/api/test-alert', { method: 'POST' }).then((x) => x.json());
  alert(r.channels.length ? `Mensagem de teste enviada para: ${r.channels.join(', ')}` : 'Nenhum canal externo configurado. Defina TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no .env.');
};
$('filters').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  filter = b.dataset.f;
  [...$('filters').children].forEach((x) => x.classList.toggle('on', x === b));
  renderSignals();
};
updateNotifyBtn();

async function load() {
  state = await fetch('/api/state').then((r) => r.json());
  state.signals.forEach((s) => seen.add(s.id));
  renderSignals(); renderMarket(); renderKpis(); renderLogs();
}

function connect() {
  const es = new EventSource('/events');
  const live = $('live');
  es.onopen = () => { live.className = 'pill on'; live.querySelector('span').textContent = 'ao vivo'; load(); };
  es.onerror = () => { live.className = 'pill off'; live.querySelector('span').textContent = 'reconectando'; };
  es.addEventListener('signal', (e) => {
    const s = JSON.parse(e.data);
    state.signals.unshift(s);
    renderSignals(); notify(s);
  });
  es.addEventListener('update', (e) => {
    const u = JSON.parse(e.data);
    const i = state.signals.findIndex((s) => s.id === u.id);
    if (i >= 0) state.signals[i] = u;
    renderSignals();
  });
  es.addEventListener('scan', (e) => {
    Object.assign(state, JSON.parse(e.data));
    renderMarket(); renderKpis();
  });
  es.addEventListener('log', (e) => { state.logs.unshift(JSON.parse(e.data)); state.logs.length = Math.min(state.logs.length, 50); renderLogs(); });
}

load().catch(() => {});
connect();
