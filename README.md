# NEXUS · Agente de oportunidades cripto 24/7

Agente que varre o mercado de criptomoedas sem parar, detecta setups técnicos
e te avisa na hora (**Telegram**, **Discord**, notificação no navegador + som),
com um painel web futurista em tempo real.

![Painel](docs/painel.png)

## O que ele faz

- A cada 60 s (configurável), baixa candles da **Binance** (dados públicos, sem chave de API) das moedas escolhidas ou das 25 de maior volume.
- Roda 4 estratégias, nos dois sentidos (alta e baixa):
  | Estratégia | Gatilho |
  |---|---|
  | **Reversão RSI** | RSI sai da sobrevenda (<30) ou da sobrecompra (>70) |
  | **Cruzamento EMA 9/21** | Cruzamento de médias a favor da tendência |
  | **Rompimento c/ volume** | Rompe a máxima/mínima de 20 períodos com volume ≥1,8x a média |
  | **Squeeze Bollinger** | Volatilidade comprimida que explode para um lado |
- Dá uma **nota de 0 a 100** a cada sinal, com base em confirmações (tendência na EMA200, volume, MACD, candle), e só alerta acima de `MIN_SCORE`.
- Cada alerta traz **entrada, alvo e stop** (calculados pelo ATR, risco:retorno 1:2) e os motivos.
- **Avisa a hora de vender** cada oportunidade aberta:
  | Aviso | Quando |
  |---|---|
  | 💰 **Hora de vender: alvo atingido** | O preço chegou no alvo, realize o lucro |
  | 🛡️ **Proteja a operação** | O preço andou a seu favor o mesmo tanto que você arriscava: mova o stop para a entrada |
  | 🛑 **Vender: stop atingido** | O preço chegou no stop (ou voltou à entrada, se protegida), saia e preserve o capital |
  | ⚠️ **Sinal de saída** | Apareceu um sinal contrário antes do alvo: o mercado virou |
  | ⏳ **Expirou** | 48 candles sem alvo nem stop |
- **Mede o desempenho real**: ganhos, perdas e resultado somado de todas as oportunidades encerradas. Use esses números para ajustar `MIN_SCORE` e as estratégias.
- Evita alertas repetidos (`COOLDOWN_MIN`).

> ⚠️ **Importante:** o agente **só avisa, não executa ordens**: você decide e opera na sua corretora. Nenhum robô consegue garantir lucro. Os sinais são análise técnica automática, e muitos vão dar stop. Teste primeiro sem dinheiro ou com valores pequenos, use sempre o stop e não opere alavancado sem experiência.

## Backtest: os resultados reais das estratégias

`npm run backtest` roda o agente sobre o histórico real da Binance, candle a candle, com o mesmo código usado ao vivo e taxa de 0,1% por ordem. Opções: `--interval 4h --months 72 --symbols BTCUSDT,ETHUSDT`.

Resultado nas 10 moedas padrão (nota mínima 65, mesma quantia em cada operação):

| Tempo gráfico | Período | Compra (LONG) | Venda (SHORT) |
|---|---|---|---|
| 15m | 12 meses | 16.118 operações, **−0,23%/op** | 14.801 op., **−0,20%/op** |
| 1h | 24 meses | 9.876 op., **−0,21%/op** | 9.469 op., **−0,16%/op** |
| 4h | 6 anos | 8.118 op., **−0,22%/op** | 7.321 op., **−0,03%/op** |

**Conclusão: com as regras atuais, nenhuma configuração mostra vantagem consistente.** Antes das taxas o resultado médio fica perto de zero, e as taxas viram prejuízo. Em 4h os lados ganham ou perdem conforme o mercado sobe ou cai no ano (compras foram bem em 2021, vendas em 2022), o que é seguir a maré e não uma vantagem da estratégia. A única exceção promissora é o *Squeeze Bollinger SHORT* em 4h (+0,47%/op, positivo em 5 de 6 anos), mas ela foi escolhida entre dezenas de combinações testadas e precisa ser confirmada em dados novos antes de qualquer uso com dinheiro.

> Por isso, trate os alertas como **ferramenta de estudo**, não como sinal para operar.

## Rodar no seu computador

Requer Node.js 20 ou superior. Não precisa instalar nenhuma dependência.

```bash
cp .env.example .env     # edite com suas configurações
npm start                # painel em http://localhost:8080
```

Para ver o painel funcionando sem internet (dados simulados): `npm run demo`.

## Receber alertas no Telegram (recomendado)

1. No Telegram, fale com **@BotFather**, envie `/newbot` e copie o token.
2. Abra uma conversa com o seu bot e envie qualquer mensagem.
3. Fale com **@userinfobot** para descobrir seu *chat id*.
4. Coloque `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` no `.env`, reinicie e clique em **Testar alerta** no painel.

## Deixar rodando 24 horas

Seu computador precisa ficar ligado, ou você hospeda em um servidor:

- **VPS (Hetzner, DigitalOcean, Oracle Free Tier…) com Docker:**
  ```bash
  docker compose up -d --build
  ```
  `restart: unless-stopped` religa o agente sozinho se o servidor reiniciar.
- **Railway / Render / Fly.io:** crie o serviço a partir deste repositório (usa o `Dockerfile`), cadastre as variáveis do `.env.example` no painel do serviço e use o plano que **não hiberna** (planos gratuitos costumam dormir e param o monitoramento).
- **Sem Docker:** `npx pm2 start src/server.js --name nexus && npx pm2 save && npx pm2 startup`.

Se o painel ficar público na internet, defina `DASHBOARD_PASSWORD`.

> Obs.: a Binance bloqueia acesso a partir de servidores nos EUA. Escolha uma região na Europa, Ásia ou América do Sul.

## Configuração (`.env`)

| Variável | Padrão | Descrição |
|---|---|---|
| `SYMBOLS` | *(vazio)* | Pares a monitorar, ex. `BTCUSDT,ETHUSDT`. Vazio = top `TOP_N` por volume |
| `TOP_N` | 25 | Quantidade de moedas quando `SYMBOLS` está vazio |
| `INTERVAL` | 15m | Tempo gráfico: 5m, 15m, 1h, 4h, 1d… |
| `SCAN_EVERY` | 60 | Segundos entre varreduras (mín. 15) |
| `MIN_SCORE` | 65 | Força mínima para alertar. Suba para receber menos alertas e mais filtrados |
| `COOLDOWN_MIN` | 120 | Minutos sem repetir o alerta da mesma moeda e estratégia |
| `ALLOW_SHORT` | 1 | `0` = só oportunidades de compra (útil para quem opera apenas spot) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | — | Alertas no Telegram |
| `DISCORD_WEBHOOK_URL` | — | Alertas no Discord |
| `DASHBOARD_PASSWORD` | — | Protege o painel com senha |

## Estrutura

```
src/indicators.js   EMA, RSI, ATR, Bollinger, MACD
src/strategies.js   estratégias e pontuação dos sinais
src/market.js       dados da Binance + mercado simulado
src/positions.js    decide a hora de sair: alvo, stop, proteção, sinal contrário
src/agent.js        loop 24/7, cooldown e alertas
src/notifier.js     Telegram e Discord
src/server.js       painel web, API e tempo real (SSE)
public/             interface
```

Testes: `npm test`
