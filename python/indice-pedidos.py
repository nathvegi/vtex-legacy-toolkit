# -*- coding: utf-8 -*-
"""
Indice de TODOS os pedidos do periodo, direto da listagem do OMS.

    python indice-pedidos.py 2024-01 2026-08

Grava indice-pedidos.csv com uma linha por pedido:
    pedido, data, status, autorizado, afiliado, origem, negado, proprio

Serve para separar venda da loja de venda de marketplace sem precisar abrir
cada pedido. Dois campos da propria listagem resolvem:

  - `affiliateId` vazio  = venda da loja (origin vem como "Marketplace")
  - `affiliateId` preenchido (ex.: codigos de Magalu, Mercado Livre, C&A...)
    = venda de marketplace (origin vem como "Fulfillment"; a loja so separa e envia)

Pedido de marketplace NAO pode entrar na conta de card testing: o pagamento
e assumido pelo parceiro, muitos nem tem cartao, e eles autorizam por um
caminho proprio. Misturados, diluem a taxa de recusa e escondem o ataque --
em nov/2024 a taxa real de 66% aparecia como 55%.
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

# Depois do pp carregado: a linha do SAIDA vinha antes e quebrava o script
# com NameError. Estava assim desde 27/08/2026, sem ninguem rodar.
SAIDA = pp.pasta_de("indice-pedidos", "indice-pedidos.csv")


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
    return todos


def main():
    if len(sys.argv) < 3:
        raise SystemExit("uso: python indice-pedidos.py AAAA-MM AAAA-MM")
    ini_ano, ini_mes = (int(x) for x in sys.argv[1].split("-"))
    fim_ano, fim_mes = (int(x) for x in sys.argv[2].split("-"))

    api = pp.Api(*pp.credenciais())
    linhas = []

    ano, mes = ini_ano, ini_mes
    while (ano, mes) <= (fim_ano, fim_mes):
        pedidos = pedidos_do_mes(api, ano, mes)
        for o in pedidos:
            afiliado = o.get("affiliateId") or ""
            autorizado = o.get("authorizedDate") or ""
            cancelado = o.get("status") == "canceled"
            linhas.append({
                "pedido": o.get("orderId", ""),
                "data": (o.get("creationDate") or "")[:10],
                "status": o.get("status", ""),
                "autorizado": autorizado,
                "afiliado": afiliado,
                "origem": o.get("origin", ""),
                "proprio": "sim" if not afiliado else "nao",
                "negado": "sim" if (cancelado and not autorizado
                                    and not afiliado) else "nao",
            })
        print("%d-%02d  %d pedidos" % (ano, mes, len(pedidos)), flush=True)
        mes += 1
        if mes > 12:
            ano, mes = ano + 1, 1

    campos = ["pedido", "data", "status", "autorizado", "afiliado", "origem",
              "proprio", "negado"]
    with io.open(SAIDA, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=campos)
        w.writeheader()
        w.writerows(linhas)

    proprios = [l for l in linhas if l["proprio"] == "sim"]
    negados = [l for l in linhas if l["negado"] == "sim"]
    print("\ntotal            : %d" % len(linhas))
    print("loja propria     : %d" % len(proprios))
    print("marketplace      : %d" % (len(linhas) - len(proprios)))
    print("negados (propria): %d" % len(negados))
    print("\ngravado: %s" % SAIDA)


if __name__ == "__main__":
    main()
