# -*- coding: utf-8 -*-
"""
Puxa pedidos da VTEX cruzando OMS com Payments.

    python python/puxa_pedidos.py 2025-01-01 2025-05-30
    python python/puxa_pedidos.py 2025-01-01 2025-12-31    # fatia sozinho

Tambem e a biblioteca compartilhada dos outros scripts Python desta pasta
(credenciais, cliente HTTP com retry, pasta_de, limpa_email).

Por que cruzar duas APIs: o workflow da VTEX cancela automaticamente tudo que
nao autoriza, entao no OMS um pagamento negado aparece so como `canceled`, com
`cancellationData.Reason` nulo. O motivo real da recusa esta na API de
Pagamentos, em `connectorResponse.status`.

Gera pedidos-<inicio>-a-<fim>.csv com uma linha por pedido.

Credenciais: le do ambiente ou de um arquivo .env ao lado deste script.
    VTEX_ACCOUNT, VTEX_APP_KEY, VTEX_APP_TOKEN
"""

import csv
import http.client
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

AQUI = os.path.dirname(os.path.abspath(__file__))
# Raiz do projeto: o .env e a pasta saida/ ficam la, compartilhados com o Node.
RAIZ = os.path.dirname(AQUI)

# A listagem do OMS trava em 30 paginas de 100. Passou disso, a janela e
# fatiada ao meio ate caber -- senao os pedidos do fim somem sem aviso.
TETO_LISTAGEM = 3000
POR_PAGINA = 100
CONCORRENCIA = 6          # a VTEX responde 429 com facilidade acima disso
TENTATIVAS = 4


# ------------------------------------------------------------- credenciais

def carrega_env():
    caminho = os.path.join(RAIZ, ".env")
    if os.path.exists(caminho):
        with io.open(caminho, encoding="utf-8") as fh:
            for linha in fh:
                linha = linha.strip()
                if not linha or linha.startswith("#") or "=" not in linha:
                    continue
                chave, valor = linha.split("=", 1)
                os.environ.setdefault(chave.strip(), valor.strip())


SAIDA = os.path.join(RAIZ, "saida")


def saida_para(nome):
    """Caminho de um arquivo GERADO. Todo CSV, planilha ou log vai para
    `saida/` -- a raiz guarda so codigo e documentacao. Sem isso a raiz vira
    uma zona: em 27/08/2026 eram 67 itens, 37 deles gerados, misturados com os
    scripts. Script novo aqui: grave em pasta_de("nome-do-script", "x.csv"),
    nunca ao lado do .py."""
    if not os.path.isdir(SAIDA):
        os.makedirs(SAIDA)
    return os.path.join(SAIDA, nome)


def pasta_de(script, nome):
    """Caminho de um arquivo gerado, dentro da pasta do script que o gera.

    Uma pasta por script, com o nome do script: quem olha `saida/` sabe de
    imediato de onde veio cada arquivo. Antes tudo caia em `saida/investigacao`
    e em 28/08/2026 eram 29 arquivos misturados, sem dizer quem gerou o que.

    Uso:  pp.pasta_de("extrai-infra", "infra-x-a-y.csv")

    Script que LE a saida de outro passa a pasta do OUTRO, nao a sua -- e por
    isso que a dependencia entre eles fica visivel na chamada."""
    dest = os.path.join(SAIDA, script)
    if not os.path.isdir(dest):
        os.makedirs(dest)
    return os.path.join(dest, nome)


def credenciais():
    carrega_env()
    conta = os.environ.get("VTEX_ACCOUNT", "").strip()
    chave = os.environ.get("VTEX_APP_KEY", "").strip()
    token = os.environ.get("VTEX_APP_TOKEN", "").strip()
    if not (conta and chave and token):
        raise SystemExit(
            "Faltam credenciais.\n"
            "Crie %s com:\n"
            "  VTEX_ACCOUNT=nomedasualoja\n"
            "  VTEX_APP_KEY=vtexappkey-...\n"
            "  VTEX_APP_TOKEN=...\n"
            % os.path.join(RAIZ, ".env")
        )
    return conta, chave, token


# --------------------------------------------------------------- http

class Api:
    def __init__(self, conta, chave, token):
        self.conta = conta
        self.cabecalhos = {
            "X-VTEX-API-AppKey": chave,
            "X-VTEX-API-AppToken": token,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def get(self, url):
        """GET com retry em 429 e 5xx. Devolve dict, ou None se desistir."""
        for tentativa in range(TENTATIVAS):
            req = urllib.request.Request(url, headers=self.cabecalhos)
            try:
                with urllib.request.urlopen(req, timeout=45) as r:
                    return json.loads(r.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504):
                    time.sleep(2 ** tentativa)
                    continue
                if e.code in (401, 403):
                    raise SystemExit(
                        "VTEX recusou a credencial (HTTP %d).\n"
                        "Confira se a chave tem permissao de leitura de pedidos."
                        % e.code
                    )
                return None
            except (OSError, http.client.HTTPException, json.JSONDecodeError):
                # OSError cobre URLError e timeout; HTTPException cobre a
                # conexao que a VTEX derruba no meio da resposta -- essa o
                # urllib nao embrulha em URLError e vazava crua.
                time.sleep(2 ** tentativa)
        return None

    def oms(self, caminho):
        return self.get("https://%s.vtexcommercestable.com.br%s"
                        % (self.conta, caminho))

    def pagamentos(self, caminho):
        return self.get("https://%s.vtexpayments.com.br%s"
                        % (self.conta, caminho))


# ------------------------------------------------------------- listagem

def conta_pedidos(api, de, ate):
    filtro = ("/api/oms/pvt/orders?f_creationDate=creationDate:[%sT00:00:00.000Z"
              " TO %sT23:59:59.999Z]&per_page=1" % (de, ate))
    r = api.oms(filtro.replace(" ", "%20"))
    if not r:
        return 0
    return int((r.get("paging") or {}).get("total", 0))


def fatia_janela(api, de, ate, profundidade=0):
    """Devolve janelas pequenas o bastante para caber no teto da listagem."""
    total = conta_pedidos(api, de, ate)
    if total == 0:
        return []
    if total <= TETO_LISTAGEM or profundidade >= 6:
        if total > TETO_LISTAGEM:
            print("  AVISO: %s a %s tem %d pedidos e o teto e %d -- alguns "
                  "ficarao de fora." % (de, ate, total, TETO_LISTAGEM))
        return [(de, ate, total)]

    d0 = datetime.strptime(de, "%Y-%m-%d")
    d1 = datetime.strptime(ate, "%Y-%m-%d")
    if (d1 - d0).days < 1:
        return [(de, ate, total)]
    meio = d0 + (d1 - d0) / 2
    esq = fatia_janela(api, de, meio.strftime("%Y-%m-%d"), profundidade + 1)
    dir_ = fatia_janela(api, (meio + timedelta(days=1)).strftime("%Y-%m-%d"),
                        ate, profundidade + 1)
    return esq + dir_


def lista_ids(api, de, ate):
    ids, pagina = [], 1
    while True:
        filtro = ("/api/oms/pvt/orders?f_creationDate=creationDate:"
                  "[%sT00:00:00.000Z TO %sT23:59:59.999Z]"
                  "&per_page=%d&page=%d" % (de, ate, POR_PAGINA, pagina))
        r = api.oms(filtro.replace(" ", "%20"))
        lote = (r or {}).get("list") or []
        if not lote:
            break
        ids.extend(o["orderId"] for o in lote)
        if len(lote) < POR_PAGINA:
            break
        pagina += 1
        if pagina > TETO_LISTAGEM // POR_PAGINA:
            break
    return ids


# --------------------------------------------------------- um pedido

def limpa_email(email):
    """A VTEX mascara com sufixo -1a2b3c.ct.vtex.com.br; sem tirar, agrupar
    por e-mail nao funciona."""
    import re
    return re.sub(r"-[0-9a-z]+\.ct\.vtex\.com\.br$", "",
                  (email or "").strip().lower())


def detalha(api, order_id):
    p = api.oms("/api/oms/pvt/orders/%s" % order_id)
    if not p:
        return None

    cliente = p.get("clientProfileData") or {}
    total = sum(t.get("value", 0) for t in (p.get("totals") or []))

    # cancellationData vem em PascalCase, nao camelCase
    canc = p.get("cancellationData") or {}
    motivo_canc = canc.get("Reason") or canc.get("reason") or ""

    linha = {
        "pedido": p.get("orderId", ""),
        "data": (p.get("creationDate") or "")[:19],
        "status_oms": p.get("status", ""),
        "autorizado_em": (p.get("authorizedDate") or "") or "",
        "motivo_cancelamento": motivo_canc,
        "nome": ("%s %s" % (cliente.get("firstName") or "",
                            cliente.get("lastName") or "")).strip(),
        "email": limpa_email(cliente.get("email")),
        "documento": cliente.get("document", ""),
        "valor": "%.2f" % (total / 100.0),
        "tid": "",
        "status_pagamento": "",
        "mensagem_adquirente": "",
        "bandeira": "",
        "bin": "",
        "ip": "",
        "device": "",
    }

    # transactionId fica no paymentData
    pagamentos = ((p.get("paymentData") or {}).get("transactions") or [])
    tid = pagamentos[0].get("transactionId") if pagamentos else None
    if not tid:
        return linha
    linha["tid"] = tid

    # IP e device ficam em fields[] da transacao
    tr = api.pagamentos("/api/pvt/transactions/%s" % tid)
    for campo in ((tr or {}).get("fields") or []):
        nome = (campo.get("name") or "").lower()
        if nome == "ip":
            linha["ip"] = campo.get("value") or ""
        elif nome in ("macid", "deviceid"):
            linha["device"] = campo.get("value") or ""

    # O status verdadeiro. returnMessage mente: ja apareceu "Transacao aprovada
    # com sucesso" com codigo 0000 em transacao negada.
    pgs = api.pagamentos("/api/pvt/transactions/%s/payments" % tid)
    if pgs:
        pg = pgs[0] if isinstance(pgs, list) else pgs
        conector = pg.get("connectorResponses") or pg.get("connectorResponse") or {}
        if isinstance(conector, list):
            conector = conector[0] if conector else {}
        linha["status_pagamento"] = (conector.get("status")
                                     or pg.get("status") or "")
        linha["mensagem_adquirente"] = (conector.get("message")
                                        or conector.get("acquirerMessage")
                                        or "")
        linha["bandeira"] = pg.get("paymentSystemName") or ""
        linha["bin"] = pg.get("bin") or ""
    return linha


# ------------------------------------------------------------------ main

def main():
    if len(sys.argv) < 3:
        raise SystemExit("uso: python python/puxa_pedidos.py AAAA-MM-DD AAAA-MM-DD")
    de, ate = sys.argv[1], sys.argv[2]
    for d in (de, ate):
        datetime.strptime(d, "%Y-%m-%d")   # valida cedo

    conta, chave, token = credenciais()
    api = Api(conta, chave, token)
    print("conta: %s   janela: %s a %s" % (conta, de, ate))

    print("\n[1/3] Medindo a janela")
    janelas = fatia_janela(api, de, ate)
    if not janelas:
        raise SystemExit("Nenhum pedido nesse periodo.")
    total_previsto = sum(n for _, _, n in janelas)
    print("  %d pedidos em %d fatia(s)" % (total_previsto, len(janelas)))

    print("\n[2/3] Listando ids")
    ids = []
    for j_de, j_ate, n in janelas:
        parte = lista_ids(api, j_de, j_ate)
        print("  %s a %s -> %d ids" % (j_de, j_ate, len(parte)))
        ids.extend(parte)
    ids = list(dict.fromkeys(ids))
    print("  %d ids unicos" % len(ids))

    print("\n[3/3] Detalhando (OMS + Payments)")
    linhas = []
    with ThreadPoolExecutor(max_workers=CONCORRENCIA) as pool:
        for i, linha in enumerate(pool.map(lambda o: detalha(api, o), ids), 1):
            if linha:
                linhas.append(linha)
            if i % 50 == 0:
                sys.stdout.write("\r  %d/%d" % (i, len(ids)))
                sys.stdout.flush()
    print("\r  %d/%d" % (len(ids), len(ids)))

    faltaram = len(ids) - len(linhas)
    if faltaram:
        print("  AVISO: %d pedidos nao puderam ser detalhados." % faltaram)

    saida = pasta_de("puxa-pedidos", "pedidos-%s-a-%s.csv" % (de, ate))
    campos = ["pedido", "data", "status_oms", "status_pagamento",
              "mensagem_adquirente", "motivo_cancelamento", "autorizado_em",
              "nome", "email", "documento", "valor", "bandeira", "bin",
              "ip", "device", "tid"]
    with io.open(saida, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=campos, extrasaction="ignore")
        w.writeheader()
        w.writerows(linhas)

    from collections import Counter
    print("\n%s" % ("=" * 52))
    print("  status do PAGAMENTO (o que vale):")
    for k, n in Counter(l["status_pagamento"] or "(vazio)"
                        for l in linhas).most_common():
        print("    %6d  %s" % (n, k))
    print("\n  status do OMS (colapsa negado em canceled):")
    for k, n in Counter(l["status_oms"] or "(vazio)"
                        for l in linhas).most_common():
        print("    %6d  %s" % (n, k))
    print("=" * 52)
    print("\n  %s\n" % saida)


if __name__ == "__main__":
    main()
