# -*- coding: utf-8 -*-
"""
Vendas em CARTAO DE CREDITO, mes a mes, da loja propria.

    python vendas-cartao.py 2023-09 2026-08

Feito para responder ao onboarding de antifraude (ClearSale, Konduto, etc.): ticket medio,
pedidos/mes em cartao e faturamento medio mensal em cartao.

Le so a listagem do OMS -- ela ja traz `totalValue` (em centavos),
`paymentNames`, `affiliateId` e `authorizedDate`. Uma chamada por pagina de
100 pedidos, sem abrir pedido a pedido.

Tres filtros, nessa ordem, e cada um tem motivo:

  1. `affiliateId` vazio  = venda da loja. Pedido de marketplace (affiliateId
     preenchido) entra com pagamento do parceiro e nao e cartao
     nosso -- ver indice-pedidos.py.
  2. `authorizedDate` preenchido e status != canceled = venda que aconteceu.
     E ISSO que tira o card testing da conta: toda tentativa de ataque morre
     como `canceled` sem autorizacao (ver docs/card-testing.md). Nao ha lista
     de CPF nem de e-mail aqui de proposito -- autorizacao e o corte limpo.
  3. paymentNames de bandeira de cartao. Pix, Boleto, Vale e gift card ficam
     de fora; o numero pedido e so cartao de credito.

Grava saida/vendas-cartao/vendas-cartao-<de>-a-<ate>.csv
"""

import calendar
import csv
import importlib.util
import io
import os
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

# Tudo que NAO e cartao de credito. Casado por pedaco do nome, minusculo,
# porque a VTEX escreve o nome do meio junto do conector ("Pix - Pagar.me").
NAO_CARTAO = ("pix", "boleto", "vale", "promissoria", "promissória",
              "gift", "credito da loja", "crédito da loja", "cashback")



def e_cartao(nomes):
    n = (nomes or "").strip().lower()
    if not n:
        return False
    return not any(m in n for m in NAO_CARTAO)


def pedidos_do_mes(api, ano, mes, max_paginas=40):
    ultimo = calendar.monthrange(ano, mes)[1]
    de = "%d-%02d-01" % (ano, mes)
    ate = "%d-%02d-%02d" % (ano, mes, ultimo)
    todos, pagina = [], 1
    while pagina <= max_paginas:
        url = ("/api/oms/pvt/orders?f_creationDate=creationDate:"
               "[%sT00:00:00.000Z TO %sT23:59:59.999Z]"
               "&per_page=100&page=%d" % (de, ate, pagina))
        lote = (api.oms(url.replace(" ", "%20")) or {}).get("list") or []
        if not lote:
            break
        todos.extend(lote)
        if len(lote) < 100:
            break
        pagina += 1
    else:
        print("  AVISO: %s bateu o teto de %d paginas -- pode faltar pedido."
              % (de, max_paginas), flush=True)
    return todos


def meses(de, ate):
    a1, m1 = int(de[:4]), int(de[5:7])
    a2, m2 = int(ate[:4]), int(ate[5:7])
    while (a1, m1) <= (a2, m2):
        yield a1, m1
        m1 += 1
        if m1 == 13:
            a1, m1 = a1 + 1, 1


def main():
    if len(sys.argv) < 3:
        raise SystemExit("uso: python vendas-cartao.py AAAA-MM AAAA-MM")
    de, ate = sys.argv[1], sys.argv[2]

    api = pp.Api(*pp.credenciais())
    linhas = []
    formas = {}

    print("%-9s %7s %8s %9s %13s %11s"
          % ("mes", "total", "loja", "cartao", "faturamento", "ticket"))
    print("-" * 62)

    for ano, mes in meses(de, ate):
        pedidos = pedidos_do_mes(api, ano, mes)
        loja = [o for o in pedidos
                if not (o.get("affiliateId") or "").strip()
                and o.get("status") != "canceled"
                and o.get("authorizedDate")]
        cartao = [o for o in loja if e_cartao(o.get("paymentNames"))]

        for o in loja:
            nome = (o.get("paymentNames") or "(vazio)").strip()
            formas[nome] = formas.get(nome, 0) + 1

        # totalValue vem em centavos.
        fat = sum((o.get("totalValue") or 0) for o in cartao) / 100.0
        ticket = fat / len(cartao) if cartao else 0.0

        linhas.append({
            "mes": "%d-%02d" % (ano, mes),
            "pedidos_total": len(pedidos),
            "pedidos_loja_vendidos": len(loja),
            "pedidos_cartao": len(cartao),
            "faturamento_cartao": round(fat, 2),
            "ticket_medio_cartao": round(ticket, 2),
        })
        print("%d-%02d   %7d %8d %9d %13.2f %11.2f"
              % (ano, mes, len(pedidos), len(loja), len(cartao), fat, ticket),
              flush=True)

    caminho = pp.pasta_de("vendas-cartao",
                          "vendas-cartao-%s-a-%s.csv" % (de, ate))
    with io.open(caminho, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(linhas[0].keys()))
        w.writeheader()
        w.writerows(linhas)

    n = len(linhas)
    tot_ped = sum(l["pedidos_cartao"] for l in linhas)
    tot_fat = sum(l["faturamento_cartao"] for l in linhas)
    print("-" * 62)
    print("MESES: %d" % n)
    print("PEDIDOS EM CARTAO (total): %d" % tot_ped)
    print("PEDIDOS EM CARTAO / MES:   %.1f" % (tot_ped / n))
    print("FATURAMENTO CARTAO (total): R$ %.2f" % tot_fat)
    print("FATURAMENTO CARTAO / MES:   R$ %.2f" % (tot_fat / n))
    print("TICKET MEDIO (cartao):      R$ %.2f"
          % (tot_fat / tot_ped if tot_ped else 0))
    print()
    print("Formas de pagamento vistas (pedidos vendidos da loja):")
    for nome, qtd in sorted(formas.items(), key=lambda x: -x[1]):
        print("  %-40s %6d  %s"
              % (nome, qtd, "CARTAO" if e_cartao(nome) else "fora"))
    print()
    print("CSV: %s" % caminho)


if __name__ == "__main__":
    main()
