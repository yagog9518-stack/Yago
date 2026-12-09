// Envio de alertas para Telegram e Discord.

const fmt = (n) => {
  if (!Number.isFinite(n)) return '-';
  const d = n >= 1000 ? 2 : n >= 1 ? 4 : n >= 0.01 ? 5 : 8;
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: d });
};

export function formatSignal(s) {
  const emoji = s.side === 'LONG' ? '🟢' : '🔴';
  const acao = s.side === 'LONG' ? 'COMPRA (alta)' : 'VENDA (baixa)';
  return [
    `${emoji} *${s.symbol.replace('USDT', '/USDT')}* — ${acao}`,
    `Estratégia: ${s.strategy}  |  Força: *${s.score}/100*`,
    '',
    `Entrada:  ${fmt(s.entry)}`,
    `Alvo:     ${fmt(s.target)}  (${s.side === 'LONG' ? '+' : '-'}${s.targetPct.toFixed(2)}%)`,
    `Stop:     ${fmt(s.stop)}  (${s.side === 'LONG' ? '-' : '+'}${s.riskPct.toFixed(2)}%)`,
    '',
    ...s.reasons.map((r) => `• ${r}`),
    '',
    '_Sinal técnico, não é garantia de lucro. Use sempre stop._',
  ].join('\n');
}

export function createNotifier(cfg, log) {
  const channels = [];

  if (cfg.telegramToken && cfg.telegramChatId) {
    channels.push(['Telegram', async (text) => {
      const res = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.telegramChatId, text, parse_mode: 'Markdown' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Telegram HTTP ${res.status}: ${await res.text()}`);
    }]);
  }

  if (cfg.discordWebhook) {
    channels.push(['Discord', async (text) => {
      const res = await fetch(cfg.discordWebhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text.slice(0, 1990) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Discord HTTP ${res.status}`);
    }]);
  }

  return {
    channels: channels.map(([n]) => n),
    async send(text) {
      await Promise.all(channels.map(async ([name, fn]) => {
        try { await fn(text); } catch (e) { log(`Falha ao enviar para ${name}: ${e.message}`, 'error'); }
      }));
    },
  };
}
