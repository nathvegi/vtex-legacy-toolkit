# -*- coding: utf-8 -*-
"""
Mapa mes a mes de pedidos negados. Serve para achar ondas de card testing.

    python mapa-mensal.py 2024
    python mapa-mensal.py 2024 2026

Negado = `status` canceled E `authorizedDate` vazio. Usa so a listagem do OMS
(nao entra no detalhe de cada pedido), entao e barato: uma chamada por pagina
de 100 pedidos.

Referencia: taxa de recusa normal de e-commerce fica entre 10% e 15%.

Marcacao:
    <<<   acima de 15% -- fora da faixa normal, vale acompanhar
    <<<!  a partir de 30% -- investigue o mes (python/extrai-infra.py)

Numa versao antiga o corte era 60% e nunca disparou -- nem nos dois meses de
44% e 48% que levaram o adquirente a bloquear a conta transacional. Alerta que
fica quieto no pior mes do ano nao serve para nada.

Mes com menos de 10 pedidos nao e marcado: 1 recusa em 2 pedidos da 50% e nao
significa nada.
"""

import calendar
import importlib.util
import os
import sys

# Faixa normal de e-commerce vai ate 15%. A partir de 30%, investigue o mes
# com python/extrai-infra.py.
NORMAL = 15
INVESTIGAR = 30

# Abaixo disto a porcentagem nao quer dizer nada e marcar so assusta.
MINIMO_PARA_MARCAR = 10

AQUI = os.path.dirname(os.path.abspath(__file__))

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

import conta_da_casa as cdc


def tira_a_casa(api, pedidos):
    """Remove os pedidos de TESTE da propria loja antes de contar.

    Eles nao sao venda nem recusa de cliente, e como quase todo teste morre
    cancelado, deixa-los dentro empurra a taxa de recusa para cima.

    A listagem do OMS nao traz e-mail, so clientName. Entao o nome serve de
    peneira barata e, so para quem bate nela, o pedido e aberto para conferir
    o e-mail de verdade -- nome sozinho nunca exclui ninguem. A regra mora em
    conta-da-casa.json.
    """
    limpos, casa = [], 0
    for o in pedidos:
        if cdc.eh_nome_da_casa(o.get("clientName")):
            det = api.oms("/api/oms/pvt/orders/" + o["orderId"]) or {}
            email = (det.get("clientProfileData") or {}).get("email")
            if cdc.eh_conta_da_casa(email):
                casa += 1
                continue
        limpos.append(o)
    return limpos, casa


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
              % (de, max_paginas))
    return todos


def main():
    if len(sys.argv) < 2:
        raise SystemExit("uso: python mapa-mensal.py ANO [ANO_FINAL]")
    ini = int(sys.argv[1])
    fim = int(sys.argv[2]) if len(sys.argv) > 2 else ini

    api = pp.Api(*pp.credenciais())
    total_da_casa = 0
    print("%-9s %7s %8s %6s %7s" % ("mes", "total", "negados", "%", "ok"))
    print("-" * 42)

    for ano in range(ini, fim + 1):
        for mes in range(1, 13):
            pedidos = pedidos_do_mes(api, ano, mes)
            pedidos, da_casa = tira_a_casa(api, pedidos)
            total_da_casa += da_casa
            if not pedidos:
                print("%d-%02d   %7d" % (ano, mes, 0), flush=True)
                continue
            negados = sum(1 for o in pedidos
                          if o.get("status") == "canceled"
                          and not o.get("authorizedDate"))
            ok = sum(1 for o in pedidos if o.get("status") != "canceled")
            taxa = 100.0 * negados / len(pedidos)
            if len(pedidos) < MINIMO_PARA_MARCAR:
                marca = ""
            elif taxa >= INVESTIGAR:
                marca = "  <<<!"
            elif taxa > NORMAL:
                marca = "  <<<"
            else:
                marca = ""
            print("%d-%02d   %7d %8d %5.0f%% %7d%s"
                  % (ano, mes, len(pedidos), negados, taxa, ok, marca), flush=True)

    if total_da_casa:
        print("")
        print("(%d pedido(s) de teste da propria loja foram tirados da conta)"
              % total_da_casa)


if __name__ == "__main__":
    main()
