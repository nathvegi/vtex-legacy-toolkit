# Scripts do checkout (VTEX legacy / Checkout 6)

São quatro blocos de JavaScript para o `checkout6-custom.js`. Três deles
conversam com o [Worker validador](../workers/validador/README.md); o
quarto só melhora a experiência no erro de "aguarde entre compras".

| Fonte (`fonte/`) | O que faz no checkout | Precisa do Worker |
|---|---|---|
| `validar-email.js` | Valida o e-mail ao sair do campo (`#client-pre-email`, `#client-email`...). Mostra a sugestão de typo clicável e trava o botão de continuar **só** dentro do formulário do e-mail. | sim (`/validar`) |
| `validar-cpf.js` | Mesmo padrão para o campo de CPF (`#client-document`), contra a blocklist de CPF. Ignora campo já preenchido e somente leitura (cliente logado). | sim (`/validar-cpf`) |
| `teto-tentativas-ip.js` | Registra cada tentativa de pagamento (observa as chamadas de transação) e bloqueia o botão de pagar quando o Worker diz que o IP passou do teto. | sim (`/tentativa-cartao`) |
| `aviso-intervalo.js` | Quando a VTEX recusa por intervalo mínimo entre compras (CHK0328 / HTTP 429), mostra uma contagem regressiva em vez de um erro genérico. **Só observa**: não intercepta nada. | não |

Todos **falham abertos**. Se o Worker não responder em 2,5 a 3 segundos, a
compra segue normalmente.

## Por que existe um passo de "build"

O `checkout6-custom.js` é público: qualquer cliente (ou fraudador) pode abrir
e ler. Os fontes em `fonte/` são muito comentados, porque explicam o
raciocínio da defesa e os bugs que já aconteceram. O build tira os
comentários e coloca a URL do seu Worker no lugar do marcador
`__VALIDADOR_URL__`.

```bash
# na raiz do toolkit, com VALIDADOR_URL preenchido no .env
npm run checkout:build
# ou só alguns blocos:
npm run checkout:build -- validar-email.js aviso-intervalo.js
```

O resultado fica em `checkout/publico/checkout6-custom.js`. Essa pasta está
fora do git porque contém a URL do seu Worker.

## Como colar na VTEX

1. Admin VTEX > *Store Setup* > *Checkout* > aba *Code* (ou
   `https://<conta>.myvtex.com/admin/checkout/#/code`), arquivo
   **`checkout6-custom.js`**.
2. **Antes de tudo, copie o conteúdo atual para um arquivo no seu
   computador.** Esse editor não tem histórico de versões.
3. Cole o conteúdo de `checkout/publico/checkout6-custom.js` **abaixo** do que
   já existe. Não apague scripts de terceiros (parceiros de pagamento,
   máscaras de campo, tags).
4. Salve. Vale na hora.

Para desfazer, apague os blocos que começam com
`// vtex-legacy-toolkit - ...`.

## Ajustes que você provavelmente vai querer

- **`INTERVALO_SEGUNDOS`** em `aviso-intervalo.js` precisa ser igual ao
  `minimumPurchaseDowntimeSeconds` da sua loja (padrão 120). Confira na API
  `GET /api/checkout/pvt/configuration/orderForm`.
- **Seletores de pagamento.** Os blocos de e-mail e CPF **nunca** travam
  cliques dentro da área de pagamento (lista `PROIBIDO`: `.payment-selector`,
  `#pagaleve`, `[id*="payment"]`, `.summary-totalizers`...). Uma versão antiga
  interceptava o clique na página toda e quebrou PicPay, Pix e Pagaleve. Se
  sua loja usa outro app de pagamento com um container próprio, acrescente o
  seletor ali.
- **Mensagens de bloqueio** ("fale com o nosso atendimento"): ajuste para o
  canal da sua loja, em `fonte/*.js` e em `MSG_BLOQUEIO` no `worker.js`.

## Testar sem estragar o relatório

- Espere o intervalo mínimo (geralmente **2 minutos**) entre uma tentativa e
  outra. Antes disso a VTEX devolve CHK0328/429, que parece defeito e não é.
- **Não teste logado como administrador**: dá erro ORD062/401 ao pagar. Use
  uma conta de cliente comum, cadastrada em `config/conta-da-casa.json` para
  não sujar os relatórios.
- Para ir até o fim sem pagar: escolha **Pix**, finalize e não pague. Depois
  cancele o pedido no admin.
- No console do navegador, `window.vltEspera` expõe funções de teste do aviso
  de intervalo.
