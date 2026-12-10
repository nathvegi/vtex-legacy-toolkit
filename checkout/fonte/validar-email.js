// ===========================================================================
// vtex-legacy-toolkit — validacao de e-mail no checkout    (v3, corrigido em 25/08/2026)
//
// APAGUE qualquer versao anterior antes de colar esta.
//
// A v2 quebrou o pagamento: ela interceptava clique em QUALQUER botao da
// pagina. Na tela de pagamento, escolher PicPay, Pix ou Pagaleve caia no
// mesmo interceptador e levava preventDefault.
//
// A v3 so age quando o botao clicado esta DENTRO do mesmo formulario que o
// campo de e-mail editavel. Botao de pagamento fica em outro container,
// entao nao e mais tocado.
//
// Cole NO FIM do checkout6-custom.js. A URL do Worker ja esta preenchida.
// ===========================================================================
(function () {
  'use strict';

  var API = '__VALIDADOR_URL__/validar';

  var cache = {};        // email -> resposta do Worker
  var liberado = {};     // email aprovado, para o clique refeito nao reentrar
  var TIMEOUT = 3000;

  var SELETOR_EMAIL =
    '#client-pre-email, #client-email, input[type="email"], input[name*="mail" i]';

  function validar(email) {
    if (cache[email]) return Promise.resolve(cache[email]);

    var pedido = fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email })
    }).then(function (r) { return r.json(); });

    var limite = new Promise(function (resolve) {
      setTimeout(function () {
        resolve({ permitir: true, status: 'TIMEOUT' });
      }, TIMEOUT);
    });

    return Promise.race([pedido, limite])
      .then(function (j) { cache[email] = j; return j; })
      .catch(function () { return { permitir: true, status: 'ERRO' }; });
  }

  // Campo de e-mail que esta na tela E aceita digitacao. Na tela de pagamento
  // o e-mail aparece como texto, nao como input editavel -- e ali que a v2
  // se enganava.
  function campoEmailEditavel() {
    var todos = document.querySelectorAll(SELETOR_EMAIL);
    for (var i = 0; i < todos.length; i++) {
      var c = todos[i];
      if (c.offsetParent === null) continue;       // escondido
      if (c.disabled || c.readOnly) continue;      // so leitura
      if (c.type === 'hidden') continue;
      return c;
    }
    return null;
  }

  // Areas que o interceptador NUNCA pode tocar. Segunda trava, caso o
  // checkout envolva tudo num <form> so -- ai o container do e-mail seria a
  // pagina inteira e cairiamos no defeito da v2, que barrava PicPay, Pix e
  // Pagaleve.
  var PROIBIDO =
    '#payment-data, #payment-group, .payment-group, .payment-method, ' +
    '.payment-selector, #pagaleve, [class*="payment"], [id*="payment"], ' +
    '#gift-card, .gift-card, #cart-to-orderform, .summary-totalizers';

  function emAreaProibida(no) {
    while (no && no !== document.body) {
      if (no.matches && no.matches(PROIBIDO)) return true;
      no = no.parentNode;
    }
    return false;
  }

  // O container do campo: o <form> mais proximo; se nao houver, o bloco logo
  // acima. E o limite de onde o interceptador age.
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

  function valorDoCampo(campo) {
    return campo ? (campo.value || '').trim().toLowerCase() : '';
  }

  function aviso(campo, texto, sugestao) {
    var id = 'vlt-email-aviso';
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

    if (sugestao) {
      el.style.cursor = 'pointer';
      el.style.textDecoration = 'underline';
      el.onclick = function () {
        campo.value = sugestao;
        // O VTEX so registra o valor novo com estes eventos; trocar
        // campo.value sozinho faria o pedido sair com o e-mail errado.
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        campo.dispatchEvent(new Event('change', { bubbles: true }));
        aviso(campo, '');
      };
    } else {
      el.style.cursor = '';
      el.style.textDecoration = '';
      el.onclick = null;
    }
  }

  // true = pode seguir
  function mostrarResultado(campo, r) {
    if (r.sugestao) {
      aviso(campo,
            r.mensagem || ('Voce quis dizer ' + r.sugestao + '? Clique aqui para corrigir.'),
            r.sugestao);
      return false;
    }
    if (r.permitir === false) {
      aviso(campo, r.mensagem || 'Use um e-mail permanente para receber seu pedido.');
      return false;
    }
    aviso(campo, '');
    return true;
  }

  // --- aviso enquanto digita ------------------------------------------------
  document.addEventListener('blur', function (ev) {
    var campo = ev.target;
    if (!campo.matches || !campo.matches(SELETOR_EMAIL)) return;
    var v = valorDoCampo(campo);
    if (!v || v.indexOf('@') === -1) { aviso(campo, ''); return; }
    validar(v).then(function (r) { mostrarResultado(campo, r); });
  }, true);

  // --- bloqueio, restrito ao formulario do e-mail ---------------------------
  document.addEventListener('click', function (ev) {
    if (emAreaProibida(ev.target)) return;    // pagamento, nunca tocar

    var campo = campoEmailEditavel();
    if (!campo) return;                       // nao ha campo editavel: sai

    var container = containerDoCampo(campo);
    if (!container || !contem(container, ev.target)) return;   // outro bloco

    var v = valorDoCampo(campo);
    if (!v || v.indexOf('@') === -1) return;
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
