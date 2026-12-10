# Card testing na VTEX legacy: como reconhecer, investigar e conter

**Card testing** é quando um robô usa o seu checkout para testar cartões
roubados. Ele faz centenas de pedidos pequenos, a maioria é negada, e os
cartões aprovados são revendidos. O prejuízo não é só o chargeback: a **taxa
de recusa** sobe, e o adquirente/gateway pode bloquear a sua conta
transacional.

## Sinais

- Taxa de recusa mensal acima de 15% (o normal em e-commerce é 10% a 15%).
  Veja com `python python/mapa-mensal.py <ano>`.
- Muitos pedidos `canceled` **sem** data de autorização, em rajadas.
- E-mails de domínio descartável, e-mails com sequência de números ou hex
  no final, ou o mesmo Gmail escrito de vários jeitos (`f.u.lano+x1`).
- O mesmo CPF ou e-mail tentando vários **cartões diferentes**. Esse é o
  sinal decisivo: cliente real repete o mesmo cartão; robô troca.
- Tráfego vindo de datacenter (AWS, OVH, Hetzner, ColoCrossing...) em vez de
  operadora residencial ou celular.

## Roteiro de investigação

1. **Qual mês?** `python python/mapa-mensal.py 2026`.
2. **Quem está por trás?** `python python/extrai-infra.py 2026-09-01 2026-09-30`
   gera uma linha por pedido negado, com IP, aparelho, BIN e e-mail. Muitos
   pedidos no mesmo IP ou aparelho, ou muitos BINs num mesmo CPF, é robô.
3. **Recusado ou desistência?** `python python/marca-cancelamento.py` separa
   cartão recusado de cliente que cancelou.
4. **Evidência para a VTEX ou o adquirente:** `npm run card-testing -- DE ATE`
   e `npm run card-testing:planilha`. A planilha agrupa os pedidos por IP,
   aparelho, e-mail e CPF e traz o código de retorno do adquirente de cada
   tentativa.
5. **Conter:**
   - domínio novo → `vigia-dominios.py` (bloqueio imediato pelo KV);
   - e-mail ou CPF → `npm run bloquear`, ou deixe o vigia de cartões fazer
     sozinho;
   - origem em datacenter → `npm run datacenter`;
   - rajada do mesmo IP → `npm run teto-ip`.

## Controles nativos da VTEX que valem ligar

Nenhum deles sozinho resolveu o caso de origem, mas todos ajudam:

- **reCAPTCHA** no checkout (`recaptchaValidation`).
- **Intervalo mínimo entre compras** (`minimumPurchaseDowntimeSeconds`).
  O `aviso-intervalo.js` deixa o erro que isso gera menos hostil para o
  cliente real.
- **Antifraude** no gateway (ClearSale, Konduto, etc.). O
  `vendas-cartao.py` gera os números que eles pedem no onboarding.

O robô de card testing costuma falar **direto com a API** do checkout, sem
abrir a página. Por isso os scripts de navegador ajudam pouco contra ele, e a
defesa que sustenta é a combinação de:
- **Worker**: ASN e blocklists, que valem também para chamadas de API feitas
  pelo navegador da loja;
- **vigia de cartões**: lê o resultado na API de Pagamentos e bloqueia
  e-mail e CPF.

## Armadilhas da API (todas já custaram tempo)

Valem para qualquer análise nova que você escrever:

1. **`/api/pvt/transactions` ignora `startTime`, `endTime` e `pageNumber`.**
   Os três são aceitos com HTTP 200 e não filtram nada. O parâmetro de página
   que funciona é `page`.
2. **O `pageSize` máximo é 10** nessa listagem. Com 25 já responde 400.
3. **O e-mail no pedido do OMS vem mascarado**, como
   `nome@dominio.com-265302430128b.ct.vtex.com.br`. Sem tirar o sufixo,
   nenhum comprador cruza com o Master Data. Veja `desmascara()` em
   `src/lib/conta-da-casa.mjs`.
4. **O número do cartão (BIN e finais) só existe em `/interactions`**,
   dentro do *texto* do callback do adquirente. Não há campo estruturado.
5. **`code: "0000"` e "Transação aprovada com sucesso" não querem dizer
   aprovada.** Alguns conectores (já visto com Pagar.me) mandam esse texto
   junto de `"status":"denied"`. Vale o `status` de dentro do callback.
6. **A busca `q=` do OMS não indexa e-mail mascarado.** Buscar por domínio
   ali devolve 0 sempre, até para domínio com centenas de pedidos.
7. **O motivo real da recusa não está no OMS.** O OMS só diz `canceled`; o
   motivo está em `/api/pvt/transactions/{id}/payments`
   (`connectorResponse`) e nas interações.
8. **Marketplace dilui a taxa de recusa.** Pedido com `affiliateId`
   preenchido vem pago pelo parceiro. Separe com `indice-pedidos.py`.

Duas bases de URL diferentes servem a API de Pagamentos:
`https://<conta>.vtexpayments.com.br/api/pvt/...` (usada pelo Python e pelo
`clientes-travados`) e
`https://<conta>.vtexcommercestable.com.br/api/payments/pvt/...` (usada pelo
`export-card-testing`). As duas funcionam com a mesma AppKey/AppToken.
