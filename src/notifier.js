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

const sign = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')}%`;

// Mensagens de saída: o momento de vender (ou encerrar uma operação vendida)
export function formatExit(s, type) {
  const name = `*${s.symbol.replace('USDT', '/USDT')}*`;
  const sair = s.side === 'LONG' ? 'VENDER' : 'ENCERRAR A VENDA (recomprar)';
  const ref = `Entrada: ${fmt(s.entry)}  |  ${s.strategy}`;
  if (type === 'protect') {
    return [`🛡️ ${name} — PROTEJA A OPERAÇÃO`,
      `O preço andou a seu favor. Mova o stop para o preço de entrada: *${fmt(s.entry)}*.`,
      'Assim, no pior caso, você sai no zero a zero.', '', `Alvo continua em ${fmt(s.target)}`, ref].join('\n');
  }
  const head = {
    ALVO: `💰 ${name} — HORA DE ${sair}: alvo atingido`,
    STOP: s.protected ? `🛡️ ${name} — ${sair}: voltou ao preço de entrada` : `🛑 ${name} — ${sair}: stop atingido`,
    SAIDA: `⚠️ ${name} — SINAL DE SAÍDA: considere ${sair.toLowerCase()} agora`,
    EXPIRADO: `⏳ ${name} — oportunidade expirou: considere ${sair.toLowerCase()}`,
  }[s.status];
  return [head, '', `Preço de saída: *${fmt(s.exitPrice)}*`, `Resultado: *${sign(s.resultPct)}*`,
    `Motivo: ${s.exitReason}`, '', ref].join('\n');
}

export function createNotifier(cfg, log) {
  const channels = [];

  if (cfg.telegramToken && cfg.telegramChatId) {
    channels.push(['Telegram', async (text) => {
      const res = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.telegramChatId, text, parse_mode: 'Markdown', disable_notification: true }), // chega sem som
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
        body: JSON.stringify({ content: text.slice(0, 1990), flags: 4096 }), // 4096 = sem notificação sonora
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
