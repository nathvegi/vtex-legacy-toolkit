// ===========================================================================
// vtex-legacy-toolkit — blocklist de CPF no checkout    (v1, 28/08/2026)
//
// Irmao do validador de e-mail: mesma API, mesma disciplina, rota diferente.
// Manda o CPF digitado para o Worker, que compara o SHA-256 dele com a lista
// mantida pelo validador/bloquear.mjs.
//
// ALCANCE — leia antes de confiar demais nisto
// So ve CPF DIGITADO. Cliente com cadastro tem o campo preenchido pelo perfil
// e nao passa por aqui; o orderForm devolve o documento mascarado ("***50"),
// entao nao adianta tentar ler de la. Conferido no console da loja em
// 28/08/2026. Isso cobre o cadastro novo -- que e o caminho de quem inventa um
// e-mail por tentativa, entao a cobertura cai justamente onde nao importa.
// E, como todo script de navegador, e invisivel para bot que fala direto com
// a API da VTEX.
//
// A MESMA TRAVA DO VALIDADOR DE E-MAIL
// A v2 daquele script quebrou PicPay/Pix/Pagaleve porque interceptava clique
// em qualquer botao da pagina. Aqui vale a regra que consertou aquilo: so age
// quando o botao clicado esta DENTRO do mesmo formulario do campo de CPF, e
// nunca dentro das areas de pagamento listadas em PROIBIDO.
//
// Cole NO FIM do checkout6-custom.js, depois do validador de e-mail.
// ===========================================================================
(function () {
  'use strict';

  var API = '__VALIDADOR_URL__/validar-cpf';
  var TIMEOUT = 3000;

  var cache = {};        // cpf (so digitos) -> resposta do Worker
  var liberado = {};     // cpf aprovado, para o clique refeito nao reentrar

  var SELETOR_CPF =
    '#client-document, input[name*="document" i], input[id*="document" i], ' +
    'input[name*="cpf" i], input[id*="cpf" i]';

  // Areas que o interceptador NUNCA pode tocar.
  var PROIBIDO =
    '#payment-data, #payment-group, .payment-group, .payment-method, ' +
    '.payment-selector, #pagaleve, [class*="payment"], [id*="payment"], ' +
    '#gift-card, .gift-card, #cart-to-orderform, .summary-totalizers';

  function digitos(v) {
    return String(v || '').replace(/\D/g, '');
  }

  function validar(cpf) {
    if (cache[cpf]) return Promise.resolve(cache[cpf]);

    var pedido = fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cpf: cpf })
    }).then(function (r) { return r.json(); });

    // Worker fora do ar ou lento NUNCA trava venda: no estouro, libera.
    var limite = new Promise(function (resolve) {
      setTimeout(function () { resolve({ permitir: true, status: 'TIMEOUT' }); }, TIMEOUT);
    });

    return Promise.race([pedido, limite])
      .then(function (j) { cache[cpf] = j; return j; })
      .catch(function () { return { permitir: true, status: 'ERRO' }; });
  }

  function campoCpfEditavel() {
    var todos = document.querySelectorAll(SELETOR_CPF);
    for (var i = 0; i < todos.length; i++) {
      var c = todos[i];
      if (c.offsetParent === null) continue;   // escondido
      if (c.disabled || c.readOnly) continue;  // so leitura: veio do cadastro
      if (c.type === 'hidden') continue;
      return c;
    }
    return null;
  }

  function emAreaProibida(no) {
    while (no && no !== document.body) {
      if (no.matches && no.matches(PROIBIDO)) return true;
      no = no.parentNode;
    }
    return false;
  }

  function containerDoCampo(campo) {
    var el = campo;
    while (el && el !== document.body) {
      if ((el.tagName || '').toLowerCase() === 'form') return el;
      el = el.parentNode;
    }
    return campo.parentNode ? campo.parentNode.parentNode : null;
  }

  function contem(container, no) {
    while (no && no !== document.body) {
      if (no === container) return true;
      no = no.parentNode;
    }
    return false;
  }

  function aviso(campo, texto) {
    var id = 'vlt-cpf-aviso';
    var el = document.getElementById(id);

    if (!texto) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
      if (campo) campo.style.borderColor = '';
      return;
    }
    if (!campo) return;

    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.style.cssText =
        'font-size:14px;margin-top:8px;line-height:1.4;color:#c0392b;font-weight:bold';
      campo.parentNode.insertBefore(el, campo.nextSibling);
    }
    el.textContent = texto;
    campo.style.borderColor = '#c0392b';
  }

  // true = pode seguir
  function mostrarResultado(campo, r) {
    if (r.permitir === false) {
      aviso(campo, r.mensagem ||
        'Nao foi possivel continuar com esses dados. Fale com o nosso atendimento.');
      return false;
    }
    aviso(campo, '');
    return true;
  }

  // --- aviso enquanto digita ------------------------------------------------
  document.addEventListener('blur', function (ev) {
    var campo = ev.target;
    if (!campo.matches || !campo.matches(SELETOR_CPF)) return;
    var v = digitos(campo.value);
    if (v.length !== 11) { aviso(campo, ''); return; }
    validar(v).then(function (r) { mostrarResultado(campo, r); });
  }, true);

  // --- bloqueio, restrito ao formulario do CPF ------------------------------
  document.addEventListener('click', function (ev) {
    if (emAreaProibida(ev.target)) return;    // pagamento, nunca tocar

    var campo = campoCpfEditavel();
    if (!campo) return;                       // cadastro ja preenchido: sai

    var container = containerDoCampo(campo);
    if (!container || !contem(container, ev.target)) return;

    var v = digitos(campo.value);
    if (v.length !== 11) return;
    if (liberado[v]) return;

    // So barra clique que de fato avanca o passo
    var alvo = ev.target, botao = null;
    while (alvo && alvo !== container) {
      var tag = (alvo.tagName || '').toLowerCase();
      var tipo = (alvo.getAttribute && alvo.getAttribute('type')) || '';
      if (tag === 'button' || (tag === 'input' && tipo === 'submit')) { botao = alvo; break; }
      alvo = alvo.parentNode;
    }
    if (!botao) return;

    var r = cache[v];
    if (r) {
      if (mostrarResultado(campo, r)) { liberado[v] = true; return; }
      ev.preventDefault();
      ev.stopPropagation();
      campo.focus();
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();
    validar(v).then(function (res) {
      if (mostrarResultado(campo, res)) {
        liberado[v] = true;
        botao.click();
      } else {
        campo.focus();
      }
    });
  }, true);
})();
