# Textos de recuperação — o que mandar pra cada situação

Os textos abaixo acompanham o `clientes-travados.mjs`. A coluna **abordagem**
do `saida/clientes-travados/clientes-para-ajudar.csv` já diz qual usar em cada linha.

Os campos entre chaves saem direto das colunas da planilha:
`{produto_no_carrinho}`, `{nome}`, `{motivo_da_recusa}`.

---

## Antes de disparar — três coisas

**1. Metade não tem nome.** Só quem chega na tela de pagamento deixa o cadastro
completo. Quem parou no carrinho ou no endereço deixou só o e-mail. Por isso
cada texto tem uma versão **com nome** e uma **sem**. Usar "Oi, cliente!" ou
deixar `{nome}` em branco no meio da frase entrega que é disparo automático e
mata a resposta.

**2. Mande de um endereço de gente, que aceita resposta.** Nada de `no-reply`.
O objetivo aqui não é a pessoa clicar num botão — é ela responder "não consegui
pagar" ou "o frete ficou caro". Essa resposta vale mais que a venda: é ela que
diz o que está quebrado no checkout.

**3. Desconto não resolve tudo.** Para quem abandonou, desconto pode ajudar.
Para quem teve o **cartão recusado**, desconto não resolve nada — o problema
não era preço, era o pagamento não passar. Oferecer desconto ali soa como se
você não tivesse lido o que aconteceu.

---

# 1. Abandonou — nunca chegou a tentar pagar

Montou o carrinho e saiu. Pode ter sido frete, dúvida de tamanho, distração.
Não force a barra: pergunte.

### Com nome

> **Assunto:** {nome}, seu {produto_no_carrinho} ainda está aqui
>
> Oi, {nome}!
>
> Vi que você separou o {produto_no_carrinho} lá na loja e não chegou a
> finalizar. Ele continua guardado no seu carrinho.
>
> Se travou em alguma coisa — tamanho, frete, prazo de entrega — é só
> responder este e-mail que eu te ajudo. Respondo pessoalmente.
>
> [Voltar pro meu carrinho]
>
> Um abraço,
> {assinatura}

### Sem nome

> **Assunto:** Seu {produto_no_carrinho} ainda está no carrinho
>
> Oi!
>
> Vi que você separou o {produto_no_carrinho} na nossa loja e não chegou a
> finalizar. Ele continua guardado.
>
> Se ficou alguma dúvida — tamanho, frete, prazo — responde aqui que eu te
> ajudo. Respondo pessoalmente.
>
> [Voltar pro meu carrinho]
>
> Um abraço,
> {assinatura}

---

# 2. Cartão recusado — tentou pagar e não passou

Esta pessoa **quis** comprar. Fez tudo, clicou em finalizar, e o banco recusou.
A frustração já é dela; não trate como esquecimento.

Não repita o motivo técnico do banco no e-mail. `{motivo_da_recusa}` é pra
**você** saber o que houve, não pra ela ler "código 1001". Se for cartão
vencido, aí sim vale dizer, porque é acionável.

### Com nome

> **Assunto:** {nome}, seu pagamento não passou — posso ajudar?
>
> Oi, {nome}!
>
> Você tentou fechar o pedido do {produto_no_carrinho} e o pagamento não foi
> aprovado pelo banco. Isso acontece bastante e quase nunca é problema seu —
> às vezes é só o banco barrando compra pela internet.
>
> Duas saídas rápidas:
>
> - **Pix**: aprova na hora, sem depender do banco liberar
> - **Outro cartão**: seu carrinho está do jeito que você deixou
>
> Se preferir, me responde aqui que eu finalizo com você.
>
> [Voltar pro meu carrinho]
>
> Um abraço,
> {assinatura}

### Quando o motivo foi cartão vencido

Troque o segundo parágrafo por:

> Você tentou fechar o pedido do {produto_no_carrinho} e o banco recusou
> porque a validade do cartão está vencida. Dá pra resolver rápido: usa o Pix,
> que aprova na hora, ou outro cartão.

---

# 3. Já é cliente e voltou

A coluna `ja_comprou_antes` diz quantos pedidos e quando foi o último. Essa
pessoa já confiou em você uma vez. Mandar o e-mail padrão de "esqueceu o
carrinho" para ela é um vacilo — parece que você não sabe quem ela é.

> **Assunto:** {nome}, que bom te ver de novo por aqui
>
> Oi, {nome}!
>
> Vi que você voltou na loja e separou o {produto_no_carrinho}, mas não chegou
> a finalizar.
>
> Se precisar de qualquer coisa — trocar tamanho, conferir prazo, ou se algo
> não funcionou na hora de pagar — me responde aqui. Cliente de casa tem
> atendimento direto comigo.
>
> [Voltar pro meu carrinho]
>
> Um abraço,
> {assinatura}

---

# WhatsApp — para quem deixou telefone

Quem chega na tela de pagamento deixa o telefone. Nesses casos o WhatsApp
converte muito mais que e-mail. Mensagem curta, sem link de rastreio, sem cara
de disparo:

> Oi, {nome}! Aqui é {seu nome}, da {loja} 🌱
>
> Vi que você tentou fechar o pedido do {produto_no_carrinho} e o pagamento
> não passou. Quer que eu te mande um Pix pra finalizar? Aprova na hora.

Para quem só abandonou, sem tentar pagar:

> Oi, {nome}! Aqui é {seu nome}, da {loja} 🌱
>
> Vi que você separou o {produto_no_carrinho} e não chegou a finalizar. Ficou
> alguma dúvida de tamanho ou frete? Posso te ajudar por aqui.

---

# Quando mandar

- **Quem visitou nos últimos 3 dias:** manda logo, o carrinho ainda está vivo
  na cabeça da pessoa
- **Entre 4 e 15 dias:** ainda vale, tom mais leve
- **Mais de 15 dias:** taxa de resposta despenca. Vale mais esperar e incluir
  numa campanha normal do que gastar um contato individual

A coluna `ultima_visita` do CSV dá isso pronto.

**Não mande duas vezes para a mesma pessoa.** O script roda semanal e a mesma
pessoa aparece de novo enquanto o carrinho estiver vivo. Marque quem já foi
contatado.
