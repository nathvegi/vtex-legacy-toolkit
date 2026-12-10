# -*- coding: utf-8 -*-
"""
Extrai os pedidos NEGADOS de uma janela e grava e-mail, nome e documento.

    python extrai-negados.py 2025-01-01 2025-01-31

Negado = status `canceled` E `authorizedDate` vazio. O OMS nao tem status de
"pagamento negado": o workflow cancela sozinho tudo que nao autoriza, entao a
unica marca confiavel de que a transacao nunca passou e a ausencia de
`authorizedDate` -- o `Authorization Id` chega a vir preenchido em pedido que
nunca foi autorizado.

Usa so a API do OMS (uma chamada por pedido). Nao busca IP nem device: para
isso, use puxa_pedidos.py, que cruza com a API de Pagamentos.
"""

import csv
import importlib.util
import io
import os
import sys
from concurrent.futures import ThreadPoolExecutor

AQUI = os.path.dirname(os.path.abspath(__file__))

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)


def lista(api, de, ate, max_paginas=40):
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


def detalha(api, order_id):
    p = api.oms("/api/oms/pvt/orders/%s" % order_id)
    if not p:
        return None
    c = p.get("clientProfileData") or {}
    return {
        "pedido": order_id,
        "data": (p.get("creationDate") or "")[:10],
        "email": pp.limpa_email(c.get("email")),
        "nome": ("%s %s" % (c.get("firstName") or "",
                            c.get("lastName") or "")).strip(),
        "documento": c.get("document") or "",
        "telefone": c.get("phone") or "",
    }


def main():
    if len(sys.argv) < 3:
        raise SystemExit("uso: python extrai-negados.py AAAA-MM-DD AAAA-MM-DD")
    de, ate = sys.argv[1], sys.argv[2]

    api = pp.Api(*pp.credenciais())
    pedidos = lista(api, de, ate)
    negados = [o["orderId"] for o in pedidos
               if o.get("status") == "canceled" and not o.get("authorizedDate")]
    print("%s a %s: %d pedidos, %d negados"
          % (de, ate, len(pedidos), len(negados)), flush=True)

    linhas = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, r in enumerate(pool.map(lambda o: detalha(api, o), negados), 1):
            if r:
                linhas.append(r)
            if i % 100 == 0:
                print("  %d/%d" % (i, len(negados)), flush=True)

    saida = pp.pasta_de("extrai-negados", "negados-%s-a-%s.csv" % (de, ate))
    with io.open(saida, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["pedido", "data", "email", "nome",
                                           "documento", "telefone"])
        w.writeheader()
        w.writerows(linhas)
    print("gravado: %s (%d linhas)" % (saida, len(linhas)), flush=True)


if __name__ == "__main__":
    main()
