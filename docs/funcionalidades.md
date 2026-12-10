# Todas as funcionalidades

Cada item abaixo pode ser usado pelo **menu** (`npm start`) ou pelo comando
indicado. Tudo que é gerado vai para `saida/<nome-do-script>/`.

Legenda das APIs da VTEX usadas:
**OMS** (pedidos) · **PAY** (Payments / gateway) · **MD** (Master Data, entidade CL) · **CAT** (catálogo, só para o nome do produto) · **CHK** (checkout).

---

## Recuperação de carrinho

### Clientes para recuperar
`npm run recuperar` · `node src/recuperacao/clientes-travados.mjs [DIAS]` · APIs: MD, OMS, PAY, CAT

Monta a lista de quem montou carrinho, não comprou e **merece um contato**.
O diferencial é cortar o card testing antes. A lista crua de "abandonou o
carrinho" numa loja atacada vem dominada por bot: na loja de origem, 28 de 54
"travados" eram fraude.

O script cruza três fontes:
1. **Master Data (CL)**: quem digitou e-mail no checkout e em que etapa parou.
2. **OMS**: quem virou pedido. Esses saem da lista.
3. **API de Pagamentos**: quantos **cartões distintos** cada e-mail e cada CPF
   usaram. Cliente real tem um cartão recusado; card testing tem treze.

Cada pessoa cai em uma de três listas:

| Arquivo | Quem entra |
|---|---|
| `fraude-descartada.csv` | já bloqueado, conta de teste da loja, domínio descartável, **3+ cartões** no e-mail ou no CPF, CPF em vários e-mails, e-mail "sem intenção" (`asdf…`, `teste…`), typo de domínio |
| `para-olhar.csv` | **2 cartões** distintos, ou 2+ sinais de cadastro incoerente (nome sem relação com o e-mail, DDD de um estado e entrega em outro, espaço duplo no nome). Você decide caso a caso. |
| `clientes-para-ajudar.csv` | o resto, do carrinho maior para o menor |

Também gera:
- `mensagens-para-enviar.txt`, com o texto pronto de cada pessoa (e-mail e
  WhatsApp). O texto muda conforme **o que travou**: abandonou, cartão
  recusado, Pix vencido, app de pagamento (Pagaleve, PicPay, Mercado Pago,
  Ame) não concluído ou erro técnico (5xx);
- `sem-como-contatar.csv`, com quem tem e-mail morto e nenhum telefone.

**Reincidentes.** Quem aparece pela 3ª vez, ou pela 2ª vez com carrinho de
R$ 250 ou mais, é marcado como "considerar LIGAR". O histórico fica em
`_aparicoes.json`.

**Já é cliente.** A coluna `ja_comprou_antes` se forma rodada a rodada: o
script guarda os compradores de cada janela em `_compradores.json`.

Os textos-modelo estão em [emails-recuperacao.md](emails-recuperacao.md).

### Investigar cliente que não conseguiu comprar
`npm run investigar -- <cpf | e-mail | "nome">` · APIs: MD, CHK, OMS

Para o "tentei finalizar e não deu". Mostra o perfil no Master Data, até qual
etapa do checkout a pessoa chegou, o carrinho (orderForm) com as mensagens de
erro e os pedidos dos últimos 3 dias.

Aceita **nome**. A causa mais comum é o e-mail digitado errado: o código de
acesso vai para o endereço errado e a compra trava sem avisar ninguém. A busca
pelo nome mostra o cadastro certo e o errado juntos.

---

## Antifraude

### Vigia de cartões
`npm run vigia` (agende de hora em hora, veja [agendamento.md](agendamento.md)) · APIs: PAY, MD, OMS · Worker

É o mesmo `clientes-travados` com `1 --bloquear --so-bloqueio`. Olha o último
dia e, para cada e-mail ou CPF com **3 ou mais cartões distintos**:
1. grava o bloqueio com uma anotação automática (cartões, período, IP) via
   `workers/validador/bloquear.mjs`;
2. publica `blocklist-emails` e `blocklist-cpfs` no KV do Worker. O checkout
   passa a recusar na hora.

É a única defesa que pega o robô que fala **direto com a API** da VTEX e nunca
roda o JavaScript do checkout. Ela age depois do fato (até 1 hora depois) e
bloqueia o e-mail e o CPF, nunca o cartão. O corte em 3 cartões foi calibrado
em 90 dias de dados reais sem falso positivo; confira na sua loja com
`afere-limite-cartoes.py` (abaixo).

"CPF em vários e-mails" **não** entra no bloqueio automático, de propósito:
pode ser uma família dividindo o CPF ou um recadastro.

### Worker validador + scripts de checkout
Veja [workers/validador/README.md](../workers/validador/README.md) e [checkout/README.md](../checkout/README.md).

| Defesa | Onde | O que faz |
|---|---|---|
| Validação de e-mail | checkout + Worker `/validar` | sintaxe, typo de domínio com sugestão clicável, domínio descartável, sem MX, padrões de e-mail gerado por robô, blocklist (comparando a **caixa** do Gmail: pontos e `+` não enganam) |
| Blocklist de CPF | checkout + Worker `/validar-cpf` | compara o SHA-256 do CPF com a blocklist |
| Teto por IP | checkout + Worker `/tentativa-cartao` | recusa a 11ª tentativa de pagamento do mesmo IP na mesma hora |
| Bloqueio de datacenter | Worker (ASN da Cloudflare) | recusa chamada vinda de AWS, OVH, Hetzner, ColoCrossing e similares. O cliente **não consegue forjar** esse dado. |
| Aviso de intervalo | checkout | no erro CHK0328/429 ("aguarde entre compras"), mostra uma contagem regressiva em vez de um erro genérico |

### Painel das defesas
`npm run painel` · Worker `/stats`

Mostra o que as defesas fizeram hoje e nos últimos 7 dias, em português:
modos ativos, validações por resultado, tentativas de pagamento, redes de
datacenter e o que merece atenção.

### Teto por IP e bloqueio de datacenter: ver, ligar, observar
`npm run teto-ip [-- ver|ligar|observar]` · `npm run datacenter [-- ver|ligar|observar]`

Mostra o histórico do `/stats` (quantas tentativas cairiam na regra) e troca
o modo no `wrangler.jsonc`, fazendo o deploy em seguida. Comece em
**observar**. Só passe para **ligar** quando o número de falsos positivos for
zero ou quase.

### Bloquear ou liberar e-mail e CPF
`npm run bloquear -- email fulano@x.com "nome, motivo"` · `cpf 123.456.789-09 "…"` · `lista` · `remover email|cpf|hash <valor>`

Grava em `workers/validador/bloqueios.json`: o e-mail e o **hash** do CPF,
sempre com anotação. Gera os JSON que vão para o KV. Pelo menu, já publica
também. **Sempre escreva nome e motivo:** o CPF não fica gravado, então a
anotação é a única forma de reconhecer a linha depois. Configure
`BLOCKLIST_BACKUP_DIR` para ter uma cópia automática numa pasta na nuvem.

### Vigia de domínios novos
`python python/vigia-dominios.py [DIAS=7]` · APIs: OMS · `nslookup`

Para cada domínio de e-mail em pedido negado que o validador ainda não
conhece, resolve o MX e classifica:

| Situação | Significado |
|---|---|
| **JÁ COBERTO** | o MX aponta para um host ou IP que o Worker já bloqueia |
| **INFRA NOVA** | servidor desconhecido: candidato a bloqueio. Entra em `workers/validador/blocklist-dominios.json` e o script imprime o comando para publicar. |
| **PROVÁVEL REAL** | MX em Google Workspace, Microsoft 365, Zoho e similares: **não bloqueie** |
| **SEM MX** | o domínio nem recebe e-mail |

### Higienizar base de e-mails
`npm run higienizar -- base.csv`

Usa as mesmas regras do validador num CSV exportado do seu CRM ou ferramenta
de e-mail marketing. Gera `.higienizado.csv` (com diagnóstico),
`.excluir.csv` (inválidos) e `.revisar.csv` (suspeitos). Detecta sozinho o
encoding e o separador.

---

## Relatórios e investigação (Python)

Todos em `python/`, sem nenhum pacote externo.

| Script | O que responde | Saída |
|---|---|---|
| `mapa-mensal.py ANO [ANO_FINAL]` | **Taxa de recusa mês a mês**, o número que o adquirente olha. Marca `<<<` acima de 15% e `<<<!` a partir de 30%. Ignora meses com menos de 10 pedidos e pedidos de teste da loja. | tela |
| `extrai-infra.py DE ATE` | **Quem está por trás dos negados**: e-mail, CPF, IP, aparelho, sessão, user-agent, bandeira, BIN e finais de cada pedido negado | `saida/extrai-infra/infra-DE-a-ATE.csv` |
| `extrai-negados.py DE ATE` | Negados com nome, CPF e telefone. Mais leve, só OMS. | `saida/extrai-negados/` |
| `puxa_pedidos.py DE ATE` | **Todos** os pedidos do período com o status real do gateway e a mensagem do adquirente (o OMS só diz "canceled"). Também é a biblioteca usada pelos outros scripts. | `saida/puxa-pedidos/` |
| `indice-pedidos.py AAAA-MM AAAA-MM` | Índice mensal separando **loja própria × marketplace** (`affiliateId`), para o marketplace não diluir a taxa de recusa | `saida/indice-pedidos/` |
| `marca-cancelamento.py` | Separa "cartão recusado" de "cliente desistiu" (`RequestedByUser`) nos arquivos do `extrai-infra` | `saida/marca-cancelamento/` |
| `vendas-cartao.py AAAA-MM AAAA-MM` | Vendas no cartão por mês (pedidos, faturamento, ticket médio), o que o antifraude pergunta no onboarding | `saida/vendas-cartao/` |
| `afere-limite-cartoes.py [DIAS=90] [email\|cpf]` | **Calibra o vigia**: quantos clientes reais seriam bloqueados com corte em 2, 3 ou 4 cartões distintos | tela |
| `vigia-dominios.py [DIAS]` | veja acima | `saida/vigia-dominios/` |

### Análise profunda de card testing (Node)
`npm run card-testing -- DE ATE` e depois `npm run card-testing:planilha`

Exporta cada pedido do período cruzado com o Payments: código de retorno do
adquirente, IP, aparelho, sessão, cartão, endereço e UTM. Monta **grupos
suspeitos** por IP, aparelho, e-mail ou CPF (2+ cartões e 80% ou mais
negados) e uma tabela de evidências por pedido, pronta para anexar num
chamado na VTEX. A planilha (`saida/gerar-xlsx/Card_Testing_VTEX.xlsx`)
destaca os riscos. É lento (3 chamadas por pedido): use num período curto.

Guia de investigação e armadilhas da API: [card-testing.md](card-testing.md).

---

## Rotinas automáticas

| Comando | Quando | O que faz |
|---|---|---|
| `node src/rotinas/agendado.mjs vigia` | de hora em hora | vigia de cartões |
| `node src/rotinas/agendado.mjs semanal` | segunda, 9h | clientes para recuperar + vigia de domínios, e manda o resumo por e-mail |
| `node src/rotinas/agendado.mjs mensal` | dia 1, 9h | taxa de recusa do mês que fechou, por e-mail |

O assunto do e-mail já traz o que importa, por exemplo `Minha Loja semanal
10/12/2026 -- DOMINIO NOVO | 4 para recuperar | 1 para decidir`. Log em
`saida/logs/`. Como agendar: [agendamento.md](agendamento.md).
