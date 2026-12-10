# Validação de e-mail no checkout — descrição técnica

Escrito a partir de uma implantação real numa loja VTEX legacy (2026).

Solução própria desenvolvida para conter cadastros automatizados no checkout,
após identificarmos três ondas de card testing entre 2024 e 2026.

---

## Por que construímos

Os controles nativos já estavam ativos durante os ataques (`recaptchaValidation
= always`, `recaptchaMinScore = 0.7`, `requiresLoginToPlaceOrder = true`,
`minimumPurchaseDowntimeSeconds = 120`) e ainda assim 2.189 pedidos
fraudulentos foram processados.

Como a loja exige login para finalizar a compra, o atacante precisa **criar
conta** antes de testar cartão — e, para receber a chave de acesso, precisa de
uma caixa de e-mail que consiga ler. Daí o uso de serviços de e-mail
temporário. Atacar esse ponto interrompe a etapa de cadastro, antes de a
transação chegar ao gateway.

---

## Arquitetura

```
cliente digita e-mail no checkout
        │
        ├─ snippet em checkout6-custom.js  (front-end)
        │       │
        │       └─ POST /validar ──► Cloudflare Worker  (API externa)
        │                                   │
        │                                   ├─ listas estáticas
        │                                   ├─ DNS-over-HTTPS (MX + A)
        │                                   └─ cache em KV, 7 dias
        │
        └─ resposta: { permitir, status, motivos[], sugestao, mensagem }
```

**Front-end:** bloco autocontido acrescentado ao final do
`checkout6-custom.js`, sem alterar nada do que já existia (scripts da Pagaleve
e campo de código de lojista permanecem intactos).

**Back-end:** Cloudflare Worker, fora da infraestrutura VTEX. Não há
dependência de app, nem de VTEX IO, nem alteração em nenhuma configuração da
plataforma.

---

## Integração com o Checkout 6

O snippet atua em dois momentos:

**1. No `blur` do campo de e-mail.** Consulta a API e exibe a mensagem abaixo
do campo. Seletores usados: `#client-pre-email`, `#client-email`,
`input[type="email"]`, `input[name*="mail"]`.

**2. No `click`, em fase de captura.** Como a consulta é assíncrona, o clique
é sempre interceptado antes do handler do Checkout. Se o e-mail é aprovado, o
clique é reemitido e o fluxo segue normalmente; se é reprovado, o passo não
avança.

O escopo da interceptação é restrito por duas travas independentes:

- o botão precisa estar **dentro do mesmo `<form>`** que o campo de e-mail
  editável;
- qualquer elemento sob `#payment-data`, `.payment-group`, `[id*="payment"]`,
  `#gift-card` ou `.summary-totalizers` é **ignorado incondicionalmente**.

A segunda trava existe porque uma versão anterior interceptava cliques em toda
a página e interferia na seleção de meio de pagamento.

Como o Checkout redesenha os passos, o campo muda de `id` entre etapas. Os
listeners são registrados no `document` com delegação, não no elemento.

Ao aceitar uma sugestão de correção, o snippet emite `input` e `change` no
campo — sem esses eventos o Checkout não registra o valor novo e o pedido
seria criado com o e-mail errado.

---

## Camadas de detecção

| Camada | Entradas | Alcance |
|---|---:|---|
| Domínios descartáveis confirmados | 46 | lista estática |
| Hostnames de MX | 2 | **pega domínio ainda inexistente** |
| IPs de MX | 9 | **pega domínio ainda inexistente** |
| Correção de erro de digitação | 31 | recupera cliente legítimo |
| Timestamp Unix no local-part | regra | independe de lista |

As camadas 2 e 3 são as mais duráveis. O atacante registra domínio novo toda
semana, mas mantém o servidor: `mail.wallywatts.com` e
`mail.wabblywabble.com` atendem 16 dos domínios que identificamos, e qualquer
domínio futuro apontado para eles é bloqueado sem atualização.

A camada 5 detecta a assinatura da onda de janeiro/2025, em que o e-mail era
montado como `nome.sobrenome<timestamp-unix>@gmail.com`, com o epoch
coincidindo com a data do pedido. Esses endereços usavam `gmail.com`, com MX
válido, e passavam por todas as demais verificações.

---

## Comportamento em falha

O validador **nunca impede uma venda por indisponibilidade própria**:

- timeout de 3 segundos por consulta;
- falha de rede, erro HTTP ou resposta inválida resultam em `permitir: true`;
- o cache em KV só armazena resultado conclusivo — erro transitório não é
  persistido por 7 dias.

---

## Resultados medidos

Aplicando as regras sobre os pedidos negados do histórico:

| Onda | Pedidos | Bloqueados | |
|---|---:|---:|---:|
| set–dez/2024 | 1.065 | 529 | 50% |
| jan/2025 | 1.059 | 1.052 | **99%** |
| jul/2026 em diante | 65 | 37 | 57% |
| **Total** | **2.189** | **1.618** | **74%** |

**Falsos positivos:** zero. Validamos contra os 8.351 contatos reais da base
da loja e nenhum foi bloqueado — incluindo domínios corporativos, de
universidade e de governo.

Domínios que aparecem em pedidos negados mas operam em Google Workspace,
Microsoft 365, Cloudflare ou e-mail de registrador são explicitamente
excluídos das listas: são clientes reais cujo cartão foi recusado por motivo
legítimo.

---

## Limitações conhecidas

**É validação de front-end.** Quem chama a API do Checkout diretamente não
executa o snippet e não é afetado. Foi exatamente o caso da onda de
setembro–dezembro/2024, cujo user-agent era `python-requests/2.31.0` — sem
navegador envolvido.

Uma validação equivalente no lado servidor, antes da criação do perfil ou do
pedido, cobriria esse vetor. Não encontramos ponto de extensão para isso no
Checkout 6.

**Não substitui análise de risco no pagamento.** Aproximadamente metade dos
pedidos da onda de 2024 usava endereços de pessoas reais, provavelmente
obtidos em vazamento. Não há nada de errado com esses e-mails; o problema está
no cartão.

---

## Manutenção

Monitoramento semanal automatizado que consulta os pedidos negados pela API
(OMS + Pagamentos), resolve o MX de cada domínio novo e classifica em três
situações: já coberto pelas listas, infraestrutura nova, ou provável cliente
real.

Domínio novo pode ser bloqueado imediatamente via KV, sem novo deploy.
