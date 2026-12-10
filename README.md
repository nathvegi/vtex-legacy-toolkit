# vtex-legacy-toolkit

Ferramentas para quem ainda opera uma loja **VTEX legacy** (CMS + Checkout 6):
defesa contra **card testing**, recuperação de carrinho **sem mandar e-mail
para bot** e relatórios de taxa de recusa.

> Procurando ferramentas de **catálogo** (exportar SKUs, estoque de uma lista,
> apagar imagens em massa)? Estão no projeto irmão
> [vtex-catalogo-toolkit](https://github.com/nathvegi/vtex-catalogo-toolkit).

Tudo nasceu da operação real de um e-commerce brasileiro que levou três ondas
de card testing entre 2024 e 2026. A taxa de recusa passou de 40%, e o
adquirente bloqueou a conta transacional. Os controles nativos (reCAPTCHA,
intervalo entre compras) já estavam ligados e não bastaram. Este repositório
é o que foi construído para sair dessa situação, agora genérico e documentado
para outras lojas.

> **Não é um produto oficial da VTEX.** Use por sua conta e risco, comece
> sempre no modo "observar" e leia a documentação antes de ligar qualquer
> bloqueio.

## O que tem aqui

| Área | O que faz |
|---|---|
| **Worker antifraude** ([workers/validador](workers/validador/)) | Cloudflare Worker chamado pelo checkout. Recusa e-mail descartável ou inexistente, e-mail e CPF da blocklist, e tráfego de datacenter. Limita tentativas de pagamento por IP. Plano gratuito da Cloudflare. |
| **Scripts de checkout** ([checkout](checkout/)) | Trechos para o `checkout6-custom.js`: validação de e-mail e CPF, teto por IP e aviso amigável de "aguarde 2 minutos" no erro CHK0328/429. |
| **Vigia de cartões** | Roda de hora em hora. Lê a API de Pagamentos, acha quem usou **3 ou mais cartões distintos** (no mesmo e-mail ou CPF) e bloqueia sozinho no Worker. Funciona mesmo quando o robô fala direto com a API e nunca executa o JavaScript do checkout. |
| **Clientes para recuperar** | Lista semanal de quem montou carrinho e não comprou, **com a fraude já filtrada**. Cada pessoa recebe uma mensagem pronta (e-mail e WhatsApp) de acordo com o motivo: abandonou, cartão recusado, Pix vencido, app de pagamento não concluído ou erro técnico. |
| **Investigação** | Rastreio de um cliente que "não conseguiu comprar", taxa de recusa mês a mês, raio-X dos pedidos negados (IP, aparelho, BIN) e planilha de card testing pronta para abrir chamado na VTEX. |
| **Avisos por e-mail** ([workers/avisos](workers/avisos/)) | Worker opcional que manda o resumo semanal e mensal para a sua caixa de entrada. |

Lista completa, com o que cada item faz, lê e grava: **[docs/funcionalidades.md](docs/funcionalidades.md)**.

## Começo rápido

Precisa de **Node.js 18+** e **Python 3.9+**. Para os Workers, também de uma
conta gratuita na Cloudflare.

```bash
git clone https://github.com/nathvegi/vtex-legacy-toolkit.git
cd vtex-legacy-toolkit
npm install
cp .env.example .env        # no Windows: copy .env.example .env
# edite o .env com a conta e a chave de aplicação da VTEX
npm start                   # abre o menu
```

O menu (`npm start`) reúne todas as funções. Cada uma também pode ser rodada
direto:

```bash
npm run recuperar                      # clientes para recuperar (últimos 7 dias)
npm run investigar -- "Maria Silva"    # um cliente que não conseguiu comprar
npm run painel                         # o que as defesas fizeram hoje
python python/mapa-mensal.py 2026      # taxa de recusa mês a mês
```

Passo a passo completo, incluindo como criar a chave de API com permissão
mínima: **[docs/instalacao.md](docs/instalacao.md)**.

## Documentação

- [Instalação e configuração](docs/instalacao.md)
- [Todas as funcionalidades](docs/funcionalidades.md)
- [Worker antifraude: deploy e uso](workers/validador/README.md)
- [Worker de avisos por e-mail](workers/avisos/README.md)
- [Scripts do checkout (Checkout 6)](checkout/README.md)
- [Card testing na VTEX: como investigar e as armadilhas da API](docs/card-testing.md)
- [Agendamento: cron e Agendador de Tarefas do Windows](docs/agendamento.md)
- [Arquitetura do validador](docs/arquitetura-validador.md)
- [Textos de recuperação de carrinho](docs/emails-recuperacao.md)

## Estrutura

```
src/
  menu.mjs              menu interativo (npm start)
  lib/                  configuração (.env), avisos, contas de teste da loja
  recuperacao/          clientes-travados (recuperação + vigia), investiga-cliente
  antifraude/           painel, teto por IP, bloqueio de datacenter
  relatorios/           export de card testing + planilha Excel
  rotinas/              resumo semanal/mensal e executor para agendamento
python/                 relatórios de pedidos (biblioteca padrão, sem pip)
workers/validador/      Cloudflare Worker antifraude + CLI de blocklist
workers/avisos/         Cloudflare Worker de alertas por e-mail
checkout/fonte/         scripts do checkout comentados (gere com npm run checkout:build)
config/                 listas locais (*.example.json versionados)
docs/                   documentação
saida/                  tudo que os scripts geram (fora do git: tem dado pessoal)
```

## Privacidade e LGPD

Os scripts leem **dados pessoais reais** dos seus clientes: nome, CPF, e-mail,
telefone e IP. Esses dados vão para `saida/`, e o `.gitignore` impede que essa
pasta, o `.env`, as planilhas e as blocklists subam para o git. Mesmo assim:

- não compartilhe a pasta `saida/` nem as planilhas geradas;
- **a blocklist de CPF guarda o hash SHA-256, e isso não é anonimização.**
  Com 10¹¹ combinações possíveis, dá para reverter em minutos. Trate o
  arquivo como se tivesse o CPF em texto puro;
- a chave de API da VTEX deve ter só as permissões necessárias (veja a
  instalação).

## Contribuindo

Issues e pull requests são bem-vindos, principalmente de quem roda VTEX
legacy e encontrou outra assinatura de ataque, outra armadilha da API ou outro
meio de pagamento que precisa de tratamento.

## Licença

[MIT](LICENSE)
