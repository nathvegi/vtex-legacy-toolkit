/**
 * vtex-legacy-toolkit - teto de tentativas de pagamento por IP no checkout
 *
 * Recusa quem passar de 10 tentativas de pagamento vindas do MESMO IP em uma
 * hora. Nada mais. Ate 02/09/2026 este arquivo se chamava "limite de cartoes",
 * e o nome mentia -- ver abaixo.
 *
 * A REGRA DOS CARTOES MORREU. NAO TENTE RESSUSCITAR AQUI.
 * A ideia original era recusar o 3o cartao DIFERENTE no mesmo e-mail. Para
 * isso e preciso ler o numero do cartao, e no checkout da VTEX esse campo vive
 * dentro de um iframe: o nosso JavaScript nao alcanca. O arquivo passou nove
 * dias em modo "bloquear" sem fazer uma unica chamada por causa disso.
 *
 * E nao adianta chutar. Sem o numero, "tentou de novo" e indistinguivel de
 * "trocou de cartao" -- e cliente com cartao recusado tentando o MESMO cartao
 * outra vez e o comportamento mais normal que existe num checkout. Contar isso
 * como cartao novo barraria gente de verdade.
 *
 * Quem enxerga o cartao e o VIGIA, que le a API de Pagamentos da VTEX depois
 * do fato -- ali o numero aparece no texto do retorno do adquirente. Ele age
 * ate uma hora depois, e bloqueia o E-MAIL e o CPF, nunca o cartao.
 *
 * ENTAO PARA QUE SERVE ISTO AQUI
 * Para uma coisa so, que o vigia nao faz: agir ANTES da transacao sair.
 * Tentativa que nao acontece nao vira recusa na taxa do adquirente -- e foi a
 * taxa de recusa que travou o transacional da loja onde isto nasceu. O vigia impede a
 * quarta tentativa; as tres primeiras ja entraram na conta.
 *
 * O QUE ELE NAO PEGA, DITO NA CARA: robo que fala direto com a API da VTEX
 * nunca executa este script. Atacante que troca de IP tambem passa. Esta e uma
 * defesa fraca e de superficie -- a que sustenta a operacao e o vigia.
 *
 * DUAS TRAVAS, DE PROPOSITO
 *   1. no clique do botao de pagar -- barra, sem travar o checkout
 *   2. na chamada de pagamento    -- so REGISTRA a tentativa, nunca barra
 * Se a VTEX mudar o botao e a trava 1 falhar, a 2 continua contando.
 *
 * REGRA DE OURO: se o Worker demorar ou cair, DEIXA PASSAR. Antifraude fora
 * do ar nunca pode impedir uma venda.
 *
 * O NUMERO DO CARTAO NAO SAI DAQUI. Quando da para ler (fora do iframe, em
 * tema antigo), mandamos so os 6 primeiros digitos e os 4 ultimos.
 */
(function () {
  'use strict';

  var API = '__VALIDADOR_URL__/tentativa-cartao';
  var TIMEOUT = 2500;

  var SELETOR_CARTAO =
    'input[autocomplete="cc-number"], #cardNumber, input[id*="cardNumber" i], ' +
    'input[name*="cardNumber" i], input[id*="card-number" i], ' +
    'input[name*="card-number" i], .card-number input';

  var SELETOR_EMAIL =
    '#client-email, input[name="clientEmail"], input[type="email"]';

  var URL_PAGAMENTO =
    /(orderForm\/[^/]+\/transaction|gatewayCallback|gateway\/pub\/transactions)/i;

  var vereditos = {};   // "bin-finais" -> resposta do Worker
  var ultimo = null;    // ultimo cartao visto no campo

  function digitos(v) {
    return String(v || '').replace(/\D/g, '');
  }

  function emailAtual() {
    try {
      var of = window.vtexjs && window.vtexjs.checkout && window.vtexjs.checkout.orderForm;
      var e = of && of.clientProfileData && of.clientProfileData.email;
      if (e) return String(e).toLowerCase();
    } catch (e) { /* orderForm indisponivel: cai para o DOM */ }
    var campo = document.querySelector(SELETOR_EMAIL);
    return campo && campo.value ? String(campo.value).trim().toLowerCase() : '';
  }

  // Le o campo e devolve so o que pode sair daqui: BIN e os 4 finais.
  function cartaoAtual() {
    var campos = document.querySelectorAll(SELETOR_CARTAO);
    for (var i = 0; i < campos.length; i++) {
      var d = digitos(campos[i].value);
      if (d.length >= 13 && d.length <= 19) {
        return { bin: d.slice(0, 6), finais: d.slice(-4), campo: campos[i] };
      }
    }
    return null;
  }

  // 'c' pode vir nulo: no checkout da VTEX o campo do cartao fica num iframe
  // e nao da para ler. Sem e-mail nao ha o que perguntar, mas sem cartao ha --
  // a tentativa continua valendo para o teto por IP. Manda bin e finais
  // vazios, que e o que o Worker espera nesse caso.
  function perguntar(c, consultar) {
    var email = emailAtual();
    if (!email) return Promise.resolve({ permitir: true });

    var pedido = fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email,
        bin: c ? c.bin : '',
        finais: c ? c.finais : '',
        consultar: !!consultar
      })
    }).then(function (r) { return r.json(); });

    var limite = new Promise(function (ok) {
      setTimeout(function () { ok({ permitir: true, status: 'TIMEOUT' }); }, TIMEOUT);
    });

    return Promise.race([pedido, limite])
      .catch(function () { return { permitir: true, status: 'ERRO' }; });
  }

  function aviso(campo, texto) {
    var id = 'vlt-lim-cartao';
    var el = document.getElementById(id);
    if (!texto) { if (el) el.remove(); if (campo) campo.style.borderColor = ''; return; }
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.style.cssText =
        'font-size:13px;margin-top:6px;line-height:1.45;color:#c0392b;font-weight:500';
      if (campo && campo.parentNode) campo.parentNode.insertBefore(el, campo.nextSibling);
      else document.body.appendChild(el);
    }
    el.textContent = texto;
    if (campo) campo.style.borderColor = '#c0392b';
  }

  // --- consulta quando o cartao termina de ser digitado ---------------------
  // Consulta NAO conta tentativa. Sem isso, corrigir um digito do numero
  // contaria como cartao novo e a pessoa seria barrada digitando.
  function conferir() {
    var c = cartaoAtual();
    if (!c) { aviso(null, ''); return; }
    var chave = c.bin + '-' + c.finais;
    if (chave === ultimo && vereditos[chave]) {
      aviso(c.campo, vereditos[chave].permitir === false ? mensagem(vereditos[chave]) : '');
      return;
    }
    ultimo = chave;
    perguntar(c, true).then(function (r) {
      vereditos[chave] = r;
      aviso(c.campo, r.permitir === false ? mensagem(r) : '');
    });
  }

  function mensagem(r) {
    return r.mensagem ||
      'Muitas tentativas com cartoes diferentes. Aguarde e tente novamente, ' +
      'ou fale com o nosso atendimento.';
  }

  document.addEventListener('blur', function (ev) {
    if (ev.target && ev.target.matches && ev.target.matches(SELETOR_CARTAO)) conferir();
  }, true);
  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.matches && ev.target.matches(SELETOR_CARTAO)) conferir();
  }, true);

  // --- trava 1: o clique do botao de pagar ---------------------------------
  document.addEventListener('click', function (ev) {
    var c = cartaoAtual();
    if (!c) return;
    var v = vereditos[c.bin + '-' + c.finais];
    if (!v || v.permitir !== false) return;

    // So barra se o clique foi mesmo num botao -- nunca num link ou num campo.
    var alvo = ev.target, botao = null, passos = 0;
    while (alvo && passos++ < 6) {
      var tag = (alvo.tagName || '').toLowerCase();
      var tipo = (alvo.getAttribute && alvo.getAttribute('type')) || '';
      if (tag === 'button' || (tag === 'input' && tipo === 'submit')) { botao = alvo; break; }
      alvo = alvo.parentNode;
    }
    if (!botao) return;

    ev.preventDefault();
    ev.stopPropagation();
    aviso(c.campo, mensagem(v));
    if (c.campo && c.campo.focus) c.campo.focus();
  }, true);

  // --- trava 2: a chamada de pagamento (so registra) ------------------------
  // Aqui NAO barramos: abortar a chamada no meio deixaria o checkout preso
  // numa tela de carregando. Registramos a tentativa, e a proxima ja cai na
  // trava 1. E tambem a rede de seguranca: se a VTEX mudar o botao e a trava
  // 1 parar de funcionar, a contagem continua correta.
  //
  // ATENCAO AO 'if (!c) return' QUE SAIU DAQUI. Ate 02/09/2026 esta funcao
  // desistia quando nao conseguia ler o cartao -- e no checkout da VTEX o
  // campo do cartao mora dentro de um iframe, entao ela desistia SEMPRE. Em
  // nove dias a rota do Worker nao recebeu UMA chamada, com o modo em
  // "bloquear": a defesa existia no papel e nao contava nada.
  //
  // Agora, sem cartao legivel, a tentativa e registrada assim mesmo, sem bin
  // nem finais. O Worker sabe o que fazer com isso: NAO entra na regra de
  // cartoes distintos -- sem o numero, repetir o mesmo cartao recusado seria
  // confundido com cartao novo e barraria cliente de verdade -- mas conta
  // para o teto por IP, que nunca precisou saber qual e o cartao.
  function registrar() {
    var c = cartaoAtual();
    perguntar(c, false).then(function (r) {
      if (c) vereditos[c.bin + '-' + c.finais] = r;
    });
  }

  var abrir = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (metodo, url) {
    this.__vltCartaoUrl = url || '';
    this.__vltCartaoMetodo = metodo || 'GET';
    return abrir.apply(this, arguments);
  };
  var enviar = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    try {
      if (URL_PAGAMENTO.test(this.__vltCartaoUrl || '') &&
          String(this.__vltCartaoMetodo).toUpperCase() === 'POST') registrar();
    } catch (e) { /* registrar nunca pode atrapalhar o envio */ }
    return enviar.apply(this, arguments);
  };

  var fetchOriginal = window.fetch;
  if (fetchOriginal) {
    window.fetch = function (entrada, opcoes) {
      try {
        var url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
        var metodo = (opcoes && opcoes.method) || (entrada && entrada.method) || 'GET';
        if (URL_PAGAMENTO.test(url) && String(metodo).toUpperCase() === 'POST') registrar();
      } catch (e) { /* idem */ }
      return fetchOriginal.apply(this, arguments);
    };
  }
})();
