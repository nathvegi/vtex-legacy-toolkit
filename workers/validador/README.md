# Worker `validador`: antifraude para o checkout VTEX legacy

Um Cloudflare Worker que o seu `checkout6-custom.js` consulta antes de deixar
a compra seguir. Ele roda no plano gratuito da Cloudflare, longe da VTEX, e
guarda estado num KV (blocklists, contadores e cache de DNS).

```
navegador (Checkout 6)                      Cloudflare
┌───────────────────────────┐   fetch   ┌─────────────────────────────┐
│ checkout6-custom.js       │ ────────▶ │ Worker validador            │
│  · validar-email.js       │  /validar │  · regras de e-mail (core)  │
│  · validar-cpf.js         │  /validar-cpf  · blocklists no KV      │
│  · teto-tentativas-ip.js  │  /tentativa-cartao · teto por IP       │
│  · aviso-intervalo.js     │           │  · ASN / datacenter         │
└───────────────────────────┘ ◀──────── │  · /stats                   │
                              permitir? └─────────────▲───────────────┘
                                                      │ wrangler kv put
                     vigia de cartões / bloquear.mjs ─┘ (blocklists)
```

## Arquivos

| Arquivo | O que é |
|---|---|
| `worker.js` | O Worker: endpoints, CORS, teto por IP, ASN, contadores. Comentado em detalhe. |
| `validador-core.mjs` | Regras de e-mail sem nenhuma dependência: domínios descartáveis, hosts e IPs de MX descartáveis, typos, padrões de robô. Usado pelo Worker e pelo `higieniza.mjs`. |
| `bloquear.mjs` | CLI para bloquear ou liberar e-mail e CPF. Grava `bloqueios.json` e gera os JSON que vão para o KV. |
| `higieniza.mjs` | Aplica as mesmas regras num CSV (limpeza de base de e-mail marketing). |
| `frontend-snippet.js` | Plug genérico para qualquer formulário (newsletter, cadastro, landing page). |
| `wrangler.jsonc` | Configuração do deploy. |

## Deploy, passo a passo

Dentro desta pasta (`workers/validador/`):

### 1. Login e KV

```bash
npx wrangler login
npx wrangler kv namespace create CACHE
```

O segundo comando imprime um `id`. Cole no `wrangler.jsonc`, no lugar de
`COLE_AQUI_O_ID_DO_NAMESPACE`.

### 2. Domínios da loja (CORS)

No `wrangler.jsonc`, em `ORIGENS_PERMITIDAS`, coloque **todos** os endereços
de onde o checkout é servido, separados por vírgula: o domínio público com e
sem `www` e o `https://<conta>.myvtex.com`. Sem isso, o navegador bloqueia a
chamada.

### 3. Publicar

```bash
npx wrangler deploy
```

Ele imprime a URL, algo como `https://vtex-validador.SEU-SUBDOMINIO.workers.dev`.
Coloque essa URL em `VALIDADOR_URL` no `.env` da raiz do toolkit.

### 4. Testar

```bash
curl -X POST https://vtex-validador.SEU-SUBDOMINIO.workers.dev/validar \
  -H "Content-Type: application/json" -d '{"email":"teste@gmial.com"}'
```

Resposta esperada: `"status":"TYPO"` com `"sugestao":"teste@gmail.com"`.
Depois abra `https://.../stats` no navegador, ou rode `npm run painel` na
raiz.

### 5. (Opcional) proteger o `/stats`

O `/stats` não expõe dado de cliente (só contadores e nomes de provedores),
mas você pode fechá-lo:

```bash
npx wrangler secret put STATS_TOKEN
```

E coloque o mesmo valor em `VALIDADOR_STATS_TOKEN` no `.env`.

### 6. Ligar no checkout

Veja [checkout/README.md](../../checkout/README.md).

## Endpoints

### `POST /validar`

```json
// pedido
{ "email": "fulano@exemplo.com" }
// resposta
{ "permitir": true, "status": "VALIDO", "risco": 0, "motivos": [], "sugestao": null }
```

| status | permitir | quando |
|---|---|---|
| `VALIDO` | sim | passou em tudo |
| `SUSPEITO` | sim | risco de 30 a 69: passa, mas é contado |
| `TYPO` | não | domínio com erro de digitação conhecido (`gmial.com`). Vem com `sugestao` para o cliente clicar. |
| `INVALIDO` | não | sintaxe inválida, domínio descartável, sem MX, padrão de robô ou risco de 70 ou mais |
| `BLOQUEADO` | não | na blocklist, ou datacenter com `ASN_MODO=bloquear` |
| `ERRO` | **sim** | falha interna. O Worker **falha aberto**: um bug nunca derruba as vendas. |

Ordem das checagens: sintaxe → blocklist de e-mail (comparada pela caixa do
Gmail, ignorando pontos e `+`) → typo → domínio descartável → timestamp
Unix no e-mail (assinatura de robô) → Gmail gerado em massa → provedor
conhecido (passa rápido, sem heurística) → prefixo de função e "gibberish" →
MX via DNS-over-HTTPS → MX em host ou IP descartável → blocklist de domínios
do KV.

### `POST /validar-cpf`

`{ "cpf": "123.456.789-09" }` → compara o **SHA-256** dos dígitos com a chave
`blocklist-cpfs`. Com menos de 11 dígitos, devolve `IGNORADO` (permite).

### `POST /tentativa-cartao`

`{ "email", "bin", "finais", "consultar" }`. O IP vem do cabeçalho
`CF-Connecting-IP`, nunca do corpo da requisição.

- **Teto por IP:** a 11ª tentativa de pagamento do mesmo IP na mesma hora
  (janela por hora cheia) é recusada (`IP_LIMITE = 10` em `worker.js`).
- **Cartões distintos:** o 3º cartão diferente (BIN + finais) no mesmo e-mail
  em 2 horas é recusado. **Atenção:** no Checkout 6 o número do cartão fica
  num iframe que o JavaScript da loja não lê. Então, na prática, só o teto por
  IP atua aqui (o `/stats` mostra `CARTAO_IGNORADO`, e isso é normal). Quem
  enxerga os cartões é o **vigia de cartões**, pela API de Pagamentos.
- `consultar: true` só pergunta, sem contar a tentativa.

### `GET /stats[?dias=N]`

Contadores do dia (ou dos últimos N dias, até 30), modos ativos
(`modo_cartao`, `modo_asn`) e as redes (ASN) que chegaram ao checkout,
marcadas como datacenter ou não. Abrir o `/stats` força a gravação imediata
dos contadores, que senão vão para o KV a cada 5 minutos.

## Chaves no KV

| Chave | Conteúdo | Validade |
|---|---|---|
| `blocklist-emails` | array JSON de e-mails | — |
| `blocklist-cpfs` | array JSON de SHA-256 de CPF | — |
| `blocklist` | array JSON de domínios extras (sem precisar de deploy) | — |
| `dom:<domínio>` | resultado do DNS daquele domínio | 7 dias |
| `ip:<hora>:<sha256(ip)>` | contador do teto por IP | 2 h |
| `cart:<sha256(email)>` | cartões vistos para o e-mail | 2 h |
| `cnt:<dia>` | contadores do `/stats` | 45 dias |
| `asn:<número>` | provedor de rede visto | 90 dias |

Publicar uma lista sempre com `--path` (arquivo), nunca com o JSON na linha de
comando: o PowerShell come as aspas e a lista sobe inválida.

```bash
npx wrangler kv key put --binding=CACHE blocklist-emails --path blocklist-emails.json --remote
```

## Modos: `observar` × `bloquear`

`CARTAO_MODO` (teto por IP e cartões) e `ASN_MODO` (datacenter) começam em
**`observar`**: contam e anotam no `/stats`, mas deixam passar. O fluxo
recomendado:

1. Deixe uns dias em `observar`.
2. Veja com `npm run teto-ip` e `npm run datacenter` quantos teriam sido
   recusados e se aparece cliente legítimo (VPN corporativa, alguma operadora).
3. Ligue com `npm run teto-ip -- ligar` (ele edita o `wrangler.jsonc` e faz o
   deploy).

A regra de datacenter tem uma lista de exceções (`ASN_NUNCA_HOSPEDAGEM`) para
Cloudflare WARP e iCloud Private Relay, que têm "cloud" no nome mas carregam
clientes de verdade.

## Manutenção

- **Domínio descartável novo:** o `python/vigia-dominios.py` encontra e
  imprime o comando de bloqueio imediato pelo KV. Para tornar permanente,
  acrescente em `DOMINIOS_DESCARTAVEIS` no `validador-core.mjs` e faça o
  deploy.
- **Prefira bloquear o MX.** Se vários domínios novos compartilham o mesmo
  servidor de e-mail, coloque o host em `MX_HOSTS_DESCARTAVEIS` ou o IP em
  `MX_IPS_DESCARTAVEIS`. Um IP derruba centenas de domínios, inclusive os que
  ainda nem existem.
- **`bloqueios.json` é a única ligação entre um hash de CPF e uma pessoa.**
  Se ele sumir, não há como saber quem está bloqueado nem como desfazer.
  Configure `BLOCKLIST_BACKUP_DIR` no `.env`. Ele **não** vai para o git.

## Emergência: o validador está barrando cliente de verdade

O mais rápido é tirar os blocos do checkout: Admin VTEX > *Store Setup* >
*Checkout* > *Code* > `checkout6-custom.js` e apague os blocos
`vtex-legacy-toolkit - ...`. O checkout volta ao normal na hora. Os blocos
também falham abertos se o Worker cair (tempo limite de 2,5 a 3 segundos).
