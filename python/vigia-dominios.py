# -*- coding: utf-8 -*-
"""
Vigia dominios novos nos pedidos negados da VTEX.

    python python/vigia-dominios.py            # ultimos 7 dias
    python python/vigia-dominios.py 30         # ultimos 30 dias

Precisa do comando `nslookup` no sistema (ja vem no Windows e no macOS; no
Linux, pacote dnsutils ou bind-utils).

Para cada dominio que aparece em pedido negado e ainda nao e conhecido pelo
validador, resolve o MX e diz se ele ja cai numa camada existente.

Tres respostas possiveis por dominio:

  JA COBERTO      o MX aponta para hostname ou IP que o Worker ja bloqueia.
                  Nao precisa fazer nada -- e o caso mais comum, porque o
                  atacante troca de dominio mas nao de servidor.

  INFRA NOVA      MX em servidor desconhecido, e o dominio nao tem cara de
                  empresa. Candidato a entrar na lista.

  PROVAVEL REAL   MX em Google Workspace, Microsoft 365, Zoho, Cloudflare ou
                  similar. NAO bloquear: empresa de verdade nao hospeda email
                  em servico corporativo pago para fazer card testing.

Le as listas direto do validador-core.mjs, entao nao duplica configuracao.
"""

import csv
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

AQUI = os.path.dirname(os.path.abspath(__file__))
# O validador vive em ./validador/, ao lado deste script. Caminho relativo de
# proposito: absoluto quebra se a pasta for movida, e foi o que aconteceu
# quando ela saiu do Desktop.
VALIDADOR = os.path.join(os.path.dirname(AQUI), "workers", "validador")
CORE = os.path.join(VALIDADOR, "validador-core.mjs")

spec = importlib.util.spec_from_file_location(
    "pp", os.path.join(AQUI, "puxa_pedidos.py"))
pp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pp)

# MX de servico corporativo pago: sinal forte de empresa real, nao de bot.
MX_LEGITIMO = re.compile(
    r"(google\.com|googlemail\.com|outlook\.com|protection\.outlook|"
    r"zoho\.com|cloudflare|registrar-servers|secureserver\.net|"
    r"locaweb|uolhost|kinghost|hostgator|titan\.email|yandex|"
    r"mimecast|proofpoint|barracuda|qq\.com|amazonaws\.com)", re.I)


# ------------------------------------------------------- listas do validador

def le_listas():
    """Extrai as listas do validador-core.mjs sem duplicar configuracao."""
    if not os.path.exists(CORE):
        raise SystemExit("Nao achei o validador em %s" % CORE)
    txt = io.open(CORE, encoding="utf-8").read()

    def bloco(nome):
        m = re.search(nome + r"\s*=\s*new Set\(\[(.*?)\]\)", txt, re.S)
        if not m:
            return set()
        return set(re.findall(r"['\"]([^'\"]+)['\"]", m.group(1)))

    return (bloco("DOMINIOS_DESCARTAVEIS"),
            bloco("MX_HOSTS_DESCARTAVEIS"),
            bloco("MX_IPS_DESCARTAVEIS"))


# ----------------------------------------------------------------------- dns

def resolve(nome, tipo):
    """nslookup em vez de socket: nao exige biblioteca externa."""
    try:
        saida = subprocess.run(
            ["nslookup", "-type=" + tipo, nome],
            capture_output=True, text=True, timeout=20,
            encoding="utf-8", errors="ignore").stdout
    except Exception:
        return []
    if tipo == "mx":
        return [l.split("=")[-1].strip().rstrip(".")
                for l in saida.splitlines() if "mail exchanger" in l]
    linhas = saida.splitlines()
    corte = 0
    for i, l in enumerate(linhas):
        if "Name:" in l or "Nome:" in l:
            corte = i
            break
    return [l.split(":")[-1].strip()
            for l in linhas[corte:] if "Address" in l or "Endereço" in l]


def analisa(dominio, dom_conhecidos, hosts, ips):
    if dominio in dom_conhecidos:
        return None                        # ja esta na lista, nada a relatar

    mxs = resolve(dominio, "mx")
    if not mxs:
        return (dominio, "SEM MX", "", "dominio nao recebe email")

    mx = mxs[0].lower()
    if mx in hosts:
        return (dominio, "JA COBERTO", mx, "hostname ja bloqueado")

    enderecos = resolve(mx, "a")
    for ip in enderecos:
        if ip in ips:
            return (dominio, "JA COBERTO", mx, "IP %s ja bloqueado" % ip)

    if MX_LEGITIMO.search(mx):
        return (dominio, "PROVAVEL REAL", mx,
                "MX em servico corporativo -- NAO bloquear")

    return (dominio, "INFRA NOVA", mx,
            "IP %s" % (enderecos[0] if enderecos else "?"))


# ---------------------------------------------------------------------- main

def main():
    dias = int(sys.argv[1]) if len(sys.argv) > 1 else 7
    hoje = datetime.now()
    de = (hoje - timedelta(days=dias)).strftime("%Y-%m-%d")
    ate = hoje.strftime("%Y-%m-%d")

    dom_conhecidos, hosts, ips = le_listas()
    print("validador conhece: %d dominios, %d hostnames, %d IPs"
          % (len(dom_conhecidos), len(hosts), len(ips)))
    print("janela: %s a %s\n" % (de, ate), flush=True)

    api = pp.Api(*pp.credenciais())

    # pedidos negados da loja (marketplace fora)
    ids, pagina = [], 1
    while pagina <= 40:
        url = ("/api/oms/pvt/orders?f_creationDate=creationDate:"
               "[%sT00:00:00.000Z TO %sT23:59:59.999Z]"
               "&per_page=100&page=%d" % (de, ate, pagina))
        r = api.oms(url.replace(" ", "%20"))
        if r is None:
            # desistiu depois das tentativas: parar aqui e dizer que parou.
            # Sem isso a pagina vazia vira "nenhum pedido negado" e o vigia
            # da tudo certo justamente quando nao olhou nada.
            raise SystemExit(
                "A VTEX nao respondeu a listagem de pedidos (pagina %d).\n"
                "Nada foi vigiado neste periodo -- rode de novo." % pagina)
        lote = r.get("list") or []
        if not lote:
            break
        ids += [o["orderId"] for o in lote
                if o.get("status") == "canceled"
                and not o.get("authorizedDate")
                and not o.get("affiliateId")]
        if len(lote) < 100:
            break
        pagina += 1

    if not ids:
        print("Nenhum pedido negado no periodo. Nada a vigiar.")
        return
    print("%d pedidos negados" % len(ids), flush=True)

    def email_do(oid):
        p = api.oms("/api/oms/pvt/orders/%s" % oid) or {}
        return pp.limpa_email((p.get("clientProfileData") or {}).get("email"))

    with ThreadPoolExecutor(max_workers=8) as pool:
        emails = [e for e in pool.map(email_do, ids) if e and "@" in e]

    dominios = Counter(e.rsplit("@", 1)[1] for e in emails)
    print("%d dominios distintos\n" % len(dominios), flush=True)

    with ThreadPoolExecutor(max_workers=8) as pool:
        achados = [r for r in pool.map(
            lambda d: analisa(d, dom_conhecidos, hosts, ips), dominios)
            if r]

    ordem = {"INFRA NOVA": 0, "SEM MX": 1, "JA COBERTO": 2, "PROVAVEL REAL": 3}
    achados.sort(key=lambda r: (ordem.get(r[1], 9), -dominios[r[0]]))

    # Sem esta linha o relatorio parecia incompleto: mostrava 5 de 17 dominios
    # e nao explicava que os outros 12 sumiram por ja estarem na lista.
    ja_na_lista = [d for d in dominios if d in dom_conhecidos]
    if ja_na_lista:
        print("%d dominio(s) ja na lista do validador, omitidos abaixo: %s\n"
              % (len(ja_na_lista),
                 ", ".join(sorted(ja_na_lista)[:8])
                 + (" ..." if len(ja_na_lista) > 8 else "")))

    print("%-28s %-14s %-34s %s" % ("dominio", "situacao", "MX", "nota"))
    print("-" * 100)
    for dominio, situacao, mx, nota in achados:
        print("%-28s %-14s %-34s %s (%dx)"
              % (dominio[:28], situacao, mx[:34], nota, dominios[dominio]))

    novos = [r for r in achados if r[1] == "INFRA NOVA"]
    print()
    if novos:
        print("=" * 70)
        print("ACAO NECESSARIA: %d dominio(s) em infraestrutura nova" % len(novos))
        print("=" * 70)
        # A lista vai para arquivo e o wrangler le do arquivo. Dois motivos:
        #
        # 1) O PowerShell 5.1 come as aspas duplas ao repassar argumento para
        #    programa externo. O comando antigo passava o JSON na linha e
        #    gravava [dominio.com] sem aspas -- JSON invalido, sem erro na
        #    tela, e o bloqueio simplesmente nao acontecia.
        # 2) O comando antigo mandava so os dominios NOVOS, substituindo a
        #    lista inteira. Um bloqueio antigo seria apagado no proximo uso.
        #
        # Aqui o arquivo e a fonte da verdade: lemos, juntamos, gravamos.
        destino = os.path.join(VALIDADOR, "blocklist-dominios.json")
        atuais = []
        if os.path.exists(destino):
            try:
                with io.open(destino, encoding="utf-8") as fh:
                    atuais = json.load(fh) or []
            except Exception as e:
                print("  ! %s ilegivel (%s) -- comecando lista nova" % (destino, e))
                atuais = []

        lista = sorted(set(atuais) | set(r[0] for r in novos))
        with io.open(destino, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(lista, ensure_ascii=False))

        print("\n%d dominio(s) na lista agora (%d ja estavam)."
              % (len(lista), len(atuais)))
        print("Gravado em %s\n" % destino)
        print("Bloqueio imediato, sem deploy -- no terminal:\n")
        print("  cd workers/validador")
        print("  npx wrangler kv key put --binding=CACHE blocklist "
              "--path blocklist-dominios.json --remote")
        print("\nE confira se subiu certo (tem que sair com aspas em cada item):\n")
        print("  npx wrangler kv key get --binding=CACHE blocklist --remote")
        print("\nSe o dominio ja tiver sido consultado, limpe o cache dele:\n")
        for r in novos:
            print("  npx wrangler kv key delete --binding=CACHE \"dom:%s\" --remote" % r[0])
        print("\nDepois, para valer permanentemente, acrescente em")
        print("DOMINIOS_DESCARTAVEIS no validador-core.mjs e rode npx wrangler deploy.")
        print("Se varios compartilharem o mesmo MX, prefira por o hostname em")
        print("MX_HOSTS_DESCARTAVEIS: pega os proximos sem precisar de update.")
    else:
        print("Nenhuma infraestrutura nova. O validador cobre tudo do periodo.")

    saida = pp.pasta_de("vigia-dominios", "vigia-%s.csv" % ate)
    with io.open(saida, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["dominio", "situacao", "mx", "nota", "pedidos"])
        for r in achados:
            w.writerow(list(r) + [dominios[r[0]]])
    print("\ngravado: %s" % saida)


if __name__ == "__main__":
    main()
