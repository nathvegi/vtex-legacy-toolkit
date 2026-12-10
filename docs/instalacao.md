# Instalação e configuração

## 1. Pré-requisitos

| Ferramenta | Para quê | Como conferir |
|---|---|---|
| Node.js 18 ou mais novo | todos os scripts `.mjs`, o menu e o `wrangler` | `node --version` |
| Python 3.9 ou mais novo | relatórios em `python/` (só biblioteca padrão, sem `pip install`) | `python --version` (`python3` no macOS/Linux) |
| `nslookup` | só o vigia de domínios | já vem no Windows e no macOS; no Linux, pacote `dnsutils` ou `bind-utils` |
| Conta Cloudflare (grátis) | os Workers `validador` e `avisos` | [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) |

## 2. Baixar e instalar

```bash
git clone https://github.com/nathvegi/vtex-legacy-toolkit.git
cd vtex-legacy-toolkit
npm install          # instala só o exceljs (planilhas) e nada mais
cp .env.example .env # Windows (cmd): copy .env.example .env
```

## 3. Criar a chave de aplicação na VTEX

1. No Admin da VTEX, crie um **perfil de acesso** (*Account settings* >
   *Roles*, ou *Configurações da conta* > *Perfis de acesso*) só com o que o
   toolkit usa:

   | Recurso | Usado por | Acesso |
   |---|---|---|
   | OMS: ver pedidos | quase tudo | leitura |
   | Payments: ver transações (*Transactions*, *View payment data*) | vigia de cartões, recuperação, análise de card testing | leitura |
   | Master Data (entidade CL) | recuperação, investigar cliente | leitura |
   | Catálogo | nome do produto no carrinho (recuperação) | leitura |
   | Checkout: orderForm | investigar cliente | leitura |

2. Em *Account settings* > *Application keys*, gere uma chave e associe a ela
   esse perfil.
3. Copie a **App Key** e o **App Token** (o token só aparece uma vez).

## 4. Preencher o `.env`

```ini
VTEX_ACCOUNT=nomedasualoja          # o "nomedasualoja" de nomedasualoja.myvtex.com
VTEX_APP_KEY=vtexappkey-nomedasualoja-XXXXXX
VTEX_APP_TOKEN=...

LOJA_NOME=Minha Loja                # aparece nos textos de recuperação e relatórios
LOJA_URL=https://www.sualoja.com.br # para montar o link dos produtos no catálogo
ASSINATURA=Ana — Minha Loja         # assinatura dos e-mails de recuperação
REMETENTE_NOME=Ana                  # "Oi! Aqui é Ana, da Minha Loja." no WhatsApp
PARCELAS_MAX=6                      # "Cartão: em até 6x" nas mensagens
```

As variáveis do Worker (`VALIDADOR_URL`, `AVISO_URL`...) ficam para depois do
deploy de cada um. Toda variável também pode vir do ambiente (útil em cron e
CI), e o ambiente tem prioridade sobre o `.env`.

Para testar a configuração:

```bash
python python/mapa-mensal.py 2026     # taxa de recusa mês a mês do ano (uns 2 minutos)
```

Se sair a tabela, está tudo certo. Se aparecer `VTEX recusou a credencial
(HTTP 401)`, a chave está errada ou o perfil não tem a permissão daquela API.

## 5. Listas locais (`config/`)

Cada arquivo tem um `.example.json` com a explicação. Copie, tire o
`.example` do nome e preencha. Os arquivos reais ficam fora do git.

| Arquivo | Para quê |
|---|---|
| `conta-da-casa.json` | E-mails e domínios da **sua equipe**. Pedidos de teste deles saem dos relatórios e da lista de recuperação. |
| `liberados.json` | Clientes que você conferiu e concluiu que são reais. Saem da fila "para olhar". |
| `email-nao-existe.json` | E-mails que voltaram como hard bounce. Não recebem mais texto de e-mail, só de WhatsApp. |

## 6. Workers da Cloudflare (opcional, mas é onde está a defesa)

Sem os Workers, o toolkit já entrega relatórios, recuperação de carrinho e
investigação. Com eles você ganha o bloqueio no checkout e o vigia
automático:

1. [workers/validador/README.md](../workers/validador/README.md): o
   antifraude. Depois do deploy, coloque a URL em `VALIDADOR_URL`.
2. [checkout/README.md](../checkout/README.md): colar os scripts no Checkout 6.
3. [workers/avisos/README.md](../workers/avisos/README.md): resumos por
   e-mail. Depois do deploy, preencha `AVISO_URL` e `AVISO_TOKEN`.
4. [agendamento.md](agendamento.md): vigia de hora em hora, rotinas semanal e
   mensal.

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| `EBUSY` / `Permission denied` ao gravar CSV ou planilha | O arquivo está aberto no Excel. Feche e rode de novo. |
| `python` não é reconhecido | No macOS/Linux o comando é `python3`. Ou defina `PYTHON=python3` no `.env`. |
| `429` da VTEX | Limite de requisições. Os scripts já esperam e tentam de novo; se persistir, rode mais tarde. |
| `npx wrangler` pede login | Rode `npx wrangler login` uma vez. |
