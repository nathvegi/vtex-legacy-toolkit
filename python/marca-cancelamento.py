# -*- coding: utf-8 -*-
"""
Separa "cartao recusado" de "cliente desistiu" nos pedidos ja extraidos.

    python marca-cancelamento.py

Gera cancelamentos.csv com pedido, requested_by_user e motivo.

Por que existe: o criterio `status=canceled` + `authorizedDate` vazio pega os
dois casos juntos. Quem cancelou o proprio pedido antes de pagar tambem fica
sem authorizedDate. Conferido contra a planilha manual de 19/08/2026 (janela
01/07 a 18/08): dos 56 que meu criterio marcava como negados, 54 eram recusa
real e 2 eram desistencia do cliente -- 3,6% de excesso.

`cancellationData.RequestedByUser` separa os dois de forma limpa (e vem em
PascalCase, nao camelCase). Custa uma chamada ao OMS por pedido.
"""

import csv
import glob
import importlib.util
import io
import os
from concurrent.futures import ThreadPoolExecutor

AQUI = os.path.dirname(os.path.abspath(__file__))

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

# Depois do pp carregado: a linha do SAIDA vinha antes e quebrava o script
# com NameError. Estava assim desde 27/08/2026, sem ninguem rodar.
SAIDA = pp.pasta_de("marca-cancelamento", "cancelamentos.csv")


def pedidos_ja_extraidos():
    ids = []
    vistos = set()
    for caminho in sorted(glob.glob(pp.pasta_de("extrai-infra", "infra-*.csv"))):  # le a saida do extrai-infra
        with io.open(caminho, encoding="utf-8-sig", newline="") as fh:
            for r in csv.DictReader(fh):
                if r["pedido"] not in vistos:
                    vistos.add(r["pedido"])
                    ids.append(r["pedido"])
    return ids


def consulta(api, order_id):
    p = api.oms("/api/oms/pvt/orders/%s" % order_id)
    if not p:
        return None
    cd = p.get("cancellationData") or {}
    return {
        "pedido": order_id,
        # PascalCase: camelCase devolve None e todo pedido viraria recusa
        "requested_by_user": "sim" if cd.get("RequestedByUser") else "nao",
        "motivo": (cd.get("Reason") or "")[:120],
    }


def main():
    ids = pedidos_ja_extraidos()
    if not ids:
        raise SystemExit("Nenhum infra-*.csv encontrado.")
    print("%d pedidos para conferir" % len(ids), flush=True)

    api = pp.Api(*pp.credenciais())
    linhas = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, r in enumerate(pool.map(lambda o: consulta(api, o), ids), 1):
            if r:
                linhas.append(r)
            if i % 200 == 0:
                print("  %d/%d" % (i, len(ids)), flush=True)

    with io.open(SAIDA, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["pedido", "requested_by_user",
                                           "motivo"])
        w.writeheader()
        w.writerows(linhas)

    desistencias = [l for l in linhas if l["requested_by_user"] == "sim"]
    print("\ncancelados pelo proprio cliente: %d de %d (%.1f%%)"
          % (len(desistencias), len(linhas),
             100.0 * len(desistencias) / max(len(linhas), 1)))
    print("gravado: %s" % SAIDA, flush=True)


if __name__ == "__main__":
    main()
