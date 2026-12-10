# -*- coding: utf-8 -*-
"""Quem e "a casa": enderecos da propria loja usados para teste no checkout.

A lista mora em config/conta-da-casa.json, um lugar so, lida por este modulo e
pelo equivalente em JavaScript (src/lib/conta-da-casa.mjs). Mexer no .json
vale para todos os relatorios de uma vez. Sem o arquivo, usa o
config/conta-da-casa.example.json (que nao filtra ninguem).
"""
import json
import os
import re
import unicodedata

_CONFIG = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config")
_REGRA = {"dominios": [], "emails": [], "prefixos": [], "nomes": []}
for _nome in ("conta-da-casa.json", "conta-da-casa.example.json"):
    _arq = os.path.join(_CONFIG, _nome)
    if os.path.exists(_arq):
        with open(_arq, encoding="utf-8") as _f:
            _REGRA.update(json.load(_f))
        break

# A VTEX mascara o e-mail do pedido com sufixo -123456b.ct.vtex.com.br.
_MASCARA = re.compile(r"-\d+b?\.ct\.vtex\.com\.br$", re.I)


def desmascara(email):
    return _MASCARA.sub("", (email or "").strip().lower())


def eh_conta_da_casa(email):
    e = desmascara(email)
    if not e:
        return False
    if any(e.endswith("@" + d.lower()) for d in _REGRA["dominios"]):
        return True
    if any(e == x.lower() for x in _REGRA["emails"]):
        return True
    if any(e.startswith(p.lower()) for p in _REGRA["prefixos"]):
        return True
    return False


def _sem_acento(t):
    t = unicodedata.normalize("NFKD", t or "")
    return "".join(c for c in t if not unicodedata.combining(c)).strip().lower()


def eh_nome_da_casa(nome):
    """Peneira barata para a listagem do OMS, que NAO traz e-mail.

    Nome nunca exclui sozinho: quem bate aqui vira candidato, e o pedido e
    aberto para conferir o e-mail em eh_conta_da_casa(). Existe cliente de
    verdade que pode se chamar parecido.
    """
    n = _sem_acento(nome)
    if not n:
        return False
    return any(_sem_acento(x) == n for x in _REGRA.get("nomes", []))
