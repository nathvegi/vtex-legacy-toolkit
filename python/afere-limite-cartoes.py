# -*- coding: utf-8 -*-
"""
Afere o corte do vigia de cartoes contra os pedidos reais.

A pergunta: 3 cartoes distintos em 24h pega cliente de verdade?

Para cada e-mail, conta quantos cartoes distintos usou dentro de qualquer
janela de 24h, e cruza com se aquele e-mail chegou a ter pedido FATURADO.
Quem tem compra faturada e cliente real -- se ele aparece acima do corte,
e falso positivo.
"""

import csv
import importlib.util
import io
import os
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

AQUI = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

DIAS = int(sys.argv[1]) if len(sys.argv) > 1 else 90


def lista(api, de, ate):
    ids, pagina = [], 1
    while pagina <= 40:
        url = ("/api/oms/pvt/orders?f_creationDate=creationDate:"
               "[%sT00:00:00.000Z TO %sT23:59:59.999Z]"
               "&per_page=100&page=%d" % (de, ate, pagina))
        lote = (api.oms(url.replace(" ", "%20")) or {}).get("list") or []
        if not lote:
            break
        ids += [o["orderId"] for o in lote if not o.get("affiliateId")]
        if len(lote) < 100:
            break
        pagina += 1
    return ids


def detalha(api, oid):
    p = api.oms("/api/oms/pvt/orders/%s" % oid)
    if not p:
        return None
    c = p.get("clientProfileData") or {}
    tx = ((p.get("paymentData") or {}).get("transactions") or [{}])[0]
    pg = (tx.get("payments") or [{}])[0]
    cartao = "%s-%s" % (pg.get("firstDigits") or "", pg.get("lastDigits") or "")
    return {
        "email": pp.limpa_email(c.get("email")),
        "cpf": (c.get("document") or "").strip(),
        "data": (p.get("creationDate") or "")[:19],
        "cartao": cartao if cartao != "-" else "",
        "faturado": p.get("status") == "invoiced",
    }


def main():
    hoje = datetime.now()
    de = (hoje - timedelta(days=DIAS)).strftime("%Y-%m-%d")
    ate = hoje.strftime("%Y-%m-%d")

    api = pp.Api(*pp.credenciais())
    ids = lista(api, de, ate)
    print("%s a %s: %d pedidos proprios" % (de, ate, len(ids)), flush=True)

    with ThreadPoolExecutor(max_workers=8) as pool:
        linhas = [r for r in pool.map(lambda o: detalha(api, o), ids) if r]
    print("detalhados: %d\n" % len(linhas), flush=True)

    CHAVE = sys.argv[2] if len(sys.argv) > 2 else "email"
    print("agrupando por: %s\n" % CHAVE)
    por_email = defaultdict(list)
    for r in linhas:
        if r.get(CHAVE):
            por_email[r[CHAVE]].append(r)

    # maior numero de cartoes distintos em qualquer janela de 24h
    resultado = []
    for email, evs in por_email.items():
        evs.sort(key=lambda r: r["data"])
        maior = 0
        for i, base in enumerate(evs):
            try:
                t0 = datetime.strptime(base["data"], "%Y-%m-%dT%H:%M:%S")
            except ValueError:
                continue
            cartoes = set()
            for outro in evs[i:]:
                try:
                    t1 = datetime.strptime(outro["data"], "%Y-%m-%dT%H:%M:%S")
                except ValueError:
                    continue
                if (t1 - t0).total_seconds() > 86400:
                    break
                if outro["cartao"]:
                    cartoes.add(outro["cartao"])
            maior = max(maior, len(cartoes))
        resultado.append({
            "email": email,
            "cartoes_24h": maior,
            "faturado": any(r["faturado"] for r in evs),
            "pedidos": len(evs),
        })

    print("%-8s %10s %12s %14s" % ("cartoes", "e-mails", "com compra", "sem compra"))
    print("-" * 50)
    for n in range(1, 7):
        grupo = [r for r in resultado if r["cartoes_24h"] == n]
        if not grupo:
            continue
        com = sum(1 for r in grupo if r["faturado"])
        print("%-8d %10d %12d %14d" % (n, len(grupo), com, len(grupo) - com))
    acima = [r for r in resultado if r["cartoes_24h"] >= 7]
    if acima:
        com = sum(1 for r in acima if r["faturado"])
        print("%-8s %10d %12d %14d" % ("7+", len(acima), com, len(acima) - com))

    print()
    for corte in (2, 3, 4):
        alvo = [r for r in resultado if r["cartoes_24h"] >= corte]
        reais = [r for r in alvo if r["faturado"]]
        print("corte em %d cartoes: bloquearia %d e-mail(s), dos quais %d "
              "COMPRARAM (falso positivo)" % (corte, len(alvo), len(reais)))
        for r in reais:
            print("    %-40s %d cartoes, %d pedidos"
                  % (r["email"], r["cartoes_24h"], r["pedidos"]))


if __name__ == "__main__":
    main()
