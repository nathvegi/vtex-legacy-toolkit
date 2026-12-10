# Worker `avisos`: alertas por e-mail

Um endereço HTTP que manda um e-mail para você quando é chamado. As rotinas
automáticas do toolkit (`npm run rotina:semanal`, `npm run rotina:mensal`)
usam este Worker para entregar o resultado na sua caixa de entrada, sem você
precisar abrir log nenhum.

É **opcional**. Sem ele, as rotinas continuam funcionando: o resultado fica no
log em `saida/logs/` e o envio é pulado com um aviso na tela.

```
script do toolkit ──POST /avisar──▶ Worker avisos ──API──▶ Resend ──▶ sua caixa
                    (Bearer token)
```

## O que você precisa

- Uma conta gratuita na [Cloudflare](https://dash.cloudflare.com/sign-up), já
  com o subdomínio `workers.dev` ativado (o painel pede isso no primeiro
  Worker).
- Uma conta gratuita no [Resend](https://resend.com). O plano free dá 100
  e-mails por dia, e as rotinas mandam alguns por semana.
- Node.js 18 ou mais novo (o `npx wrangler` vem junto).

## Passo a passo

### 1. Crie a conta no Resend com o e-mail que vai receber os avisos

Enquanto você não verificar um domínio próprio no Resend, ele **só entrega no
e-mail da própria conta**. É essa regra que permite mandar sem mexer no seu
DNS. Então crie a conta com o mesmo endereço que você vai colocar em
`DESTINO`.

### 2. Gere a chave da API

No Resend: *API Keys* > *Create API Key*. A chave começa com `re_`. Copie na
hora, porque ela não é mostrada de novo.

### 3. Ajuste o `wrangler.jsonc`

Troque `DESTINO` pelo seu e-mail. Se quiser, troque também o `name`, que vira
parte da URL.

### 4. Publique

Dentro desta pasta (`workers/avisos/`):

```bash
npx wrangler login          # abre o navegador para autorizar, só na 1ª vez
npx wrangler deploy
```

O deploy imprime a URL do Worker, algo como
`https://vtex-avisos.SEU-SUBDOMINIO.workers.dev`.

### 5. Cadastre os dois segredos

```bash
npx wrangler secret put RESEND_API_KEY     # cole a chave re_...
npx wrangler secret put AVISO_TOKEN        # cole uma senha longa e aleatória
```

Para gerar uma senha aleatória:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Guarde esse token, porque você vai colocá-lo no `.env` do toolkit no passo 7.
Segredos não ficam em nenhum arquivo do repositório. Para conferir qual está
valendo, abra no painel da Cloudflare: *Workers* > *vtex-avisos* >
*Settings* > *Variables and Secrets*.

### 6. Confira

Abra no navegador `https://vtex-avisos.SEU-SUBDOMINIO.workers.dev/saude`.

Tem que aparecer `"tem_chave": true` e `"tem_token": true`. Essa página nunca
mostra o valor dos segredos, só se eles existem.

Teste um envio (bash, macOS ou Linux):

```bash
curl -X POST https://vtex-avisos.SEU-SUBDOMINIO.workers.dev/avisar \
  -H "Authorization: Bearer SEU_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"assunto":"teste","texto":"chegou"}'
```

No PowerShell do Windows:

```powershell
Invoke-RestMethod -Method Post -Uri https://vtex-avisos.SEU-SUBDOMINIO.workers.dev/avisar `
  -Headers @{ Authorization = "Bearer SEU_TOKEN" } -ContentType "application/json" `
  -Body '{"assunto":"teste","texto":"chegou"}'
```

Resposta boa: `{"enviado":true,"id":"..."}`. Se vier `{"enviado":false,...}`,
o motivo vem escrito junto. Quase sempre é o `DESTINO` diferente do e-mail da
conta Resend.

### 7. Ligue o toolkit ao Worker

No `.env` da raiz do toolkit:

```ini
AVISO_URL=https://vtex-avisos.SEU-SUBDOMINIO.workers.dev/avisar
AVISO_TOKEN=o-mesmo-token-do-passo-5
```

## Segurança

- O `/avisar` só responde a quem manda o token certo. Sem ele, a resposta é
  `404`, então quem tenta adivinhar o endereço nem descobre que ele existe.
- O token é comparado em tempo constante, o que impede descobri-lo um
  caractere por vez medindo o tempo de resposta.
- Assunto e texto têm limite de tamanho (200 e 20.000 caracteres).
- Chave e token são *secrets* da Cloudflare: ficam cifrados lá e nunca
  aparecem no código nem no `wrangler.jsonc`.

## Usar outro provedor de e-mail

Só a função `enviar()` em `worker.js` conversa com o Resend. Para usar
SendGrid, Mailgun ou o Email Sending nativo da Cloudflare (se o seu domínio
estiver na Cloudflare), basta reescrever essa função. O resto do arquivo
continua igual.
