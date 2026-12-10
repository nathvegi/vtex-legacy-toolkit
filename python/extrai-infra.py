# -*- coding: utf-8 -*-
"""
Extrai IP, device e dados de cartao dos pedidos NEGADOS de uma janela.

    python extrai-infra.py 2025-01-01 2025-01-31

IP, macId (device), sessionId e userAgent nao vem no pedido do OMS nem no
relatorio nativo do admin: ficam em `fields[]` da transacao, na API de
Pagamentos, que e outro dominio (vtexpayments.com.br).

Sao 2 chamadas por pedido: OMS para achar o transactionId, Pagamentos para os
campos. Em janela grande isso demora — rode em segundo plano.
"""

import csv
import importlib.util
import io
import os
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

AQUI = os.path.dirname(os.path.abspath(__file__))

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

CAMPOS_INTERESSE = {
    "ip": "ip",
    "macid": "device",
    "deviceid": "device",
    "sessionid": "sessao",
    "useragent": "user_agent",
}


def lista_negados(api, de, ate, max_paginas=40):
    ids, pagina = [], 1
    while pagina <= max_paginas:
        url = ("/api/oms/pvt/orders?f_creationDate=creationDate:"
               "[%sT00:00:00.000Z TO %sT23:59:59.999Z]"
               "&per_page=100&page=%d" % (de, ate, pagina))
        lote = (api.oms(url.replace(" ", "%20")) or {}).get("list") or []
        if not lote:
            break
        ids.extend(o["orderId"] for o in lote
                   if o.get("status") == "canceled"
                   and not o.get("authorizedDate"))
        if len(lote) < 100:
            break
        pagina += 1
    return ids


def infra(api, order_id):
    p = api.oms("/api/oms/pvt/orders/%s" % order_id)
    if not p:
        return None

    c = p.get("clientProfileData") or {}
    linha = {
        "pedido": order_id,
        "data": (p.get("creationDate") or "")[:19],
        "email": pp.limpa_email(c.get("email")),
        "documento": c.get("document") or "",
        "ip": "", "device": "", "sessao": "", "user_agent": "",
        "bandeira": "", "bin": "", "finais": "",
    }

    transacoes = ((p.get("paymentData") or {}).get("transactions") or [])
    if not transacoes:
        return linha
    pagamentos = transacoes[0].get("payments") or []
    if pagamentos:
        pg = pagamentos[0]
        linha["bandeira"] = pg.get("paymentSystemName") or ""
        linha["bin"] = pg.get("firstDigits") or ""
        linha["finais"] = pg.get("lastDigits") or ""

    tid = transacoes[0].get("transactionId")
    if not tid:
        return linha

    tr = api.pagamentos("/api/pvt/transactions/%s" % tid)
    for campo in ((tr or {}).get("fields") or []):
        destino = CAMPOS_INTERESSE.get((campo.get("name") or "").lower())
        if destino and not linha[destino]:
            linha[destino] = campo.get("value") or ""
    return linha


def main():
    if len(sys.argv) < 3:
        raise SystemExit("uso: python extrai-infra.py AAAA-MM-DD AAAA-MM-DD")
    de, ate = sys.argv[1], sys.argv[2]

    api = pp.Api(*pp.credenciais())
    ids = lista_negados(api, de, ate)
    print("%s a %s: %d pedidos negados" % (de, ate, len(ids)), flush=True)

    linhas = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, r in enumerate(pool.map(lambda o: infra(api, o), ids), 1):
            if r:
                linhas.append(r)
            if i % 100 == 0:
                print("  %d/%d" % (i, len(ids)), flush=True)

    saida = pp.pasta_de("extrai-infra", "infra-%s-a-%s.csv" % (de, ate))
    campos = ["pedido", "data", "email", "documento", "ip", "device",
              "sessao", "user_agent", "bandeira", "bin", "finais"]
    with io.open(saida, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=campos, extrasaction="ignore")
        w.writeheader()
        w.writerows(linhas)

    com_ip = [l for l in linhas if l["ip"]]
    print("\ncom IP preenchido: %d/%d" % (len(com_ip), len(linhas)))
    if com_ip:
        ips = Counter(l["ip"] for l in com_ip)
        print("IPs distintos: %d" % len(ips))
        print("top 15:")
        for ip, n in ips.most_common(15):
            print("  %5d  %s" % (n, ip))
    print("\ngravado: %s" % saida, flush=True)


if __name__ == "__main__":
    main()
