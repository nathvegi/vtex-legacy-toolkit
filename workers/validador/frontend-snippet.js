/**
 * frontend-snippet.js — plug do validador em formulário existente (newsletter, cadastro, landing page)
 * Cole antes do </body> ou como custom script no VTEX / RD Station.
 *
 * Valida no blur e trava o submit. Se o Worker cair, deixa passar:
 * validador fora do ar nunca pode impedir uma venda.
 */
(function () {
  var API = 'https://vtex-validador.<seu-subdominio>.workers.dev/validar';
  var cache = {};

  function validar(email) {
    if (cache[email]) return Promise.resolve(cache[email]);
    return fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email }),
    })
      .then(function (r) { return r.json(); })
      .then(function (j) { cache[email] = j; return j; })
      .catch(function () { return { permitir: true, status: 'ERRO' }; });
  }

  function aviso(campo, texto, tipo) {
    var id = 'vlt-val-' + (campo.name || 'email');
    var el = document.getElementById(id);
    if (!texto) { if (el) el.remove(); campo.style.borderColor = ''; return; }
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.style.cssText = 'font-size:13px;margin-top:4px;line-height:1.4';
      campo.parentNode.insertBefore(el, campo.nextSibling);
    }
    el.style.color = tipo === 'erro' ? '#c0392b' : '#8a6d3b';
    el.textContent = texto;
    campo.style.borderColor = tipo === 'erro' ? '#c0392b' : '';
  }

  function ligar(campo) {
    if (campo.dataset.vltVal) return;
    campo.dataset.vltVal = '1';

    campo.addEventListener('blur', function () {
      var v = campo.value.trim();
      if (!v || v.indexOf('@') === -1) return aviso(campo, '');
      validar(v).then(function (r) {
        if (r.sugestao) {
          aviso(campo, r.mensagem || 'Confere o e-mail?', 'erro');
          // clique no aviso aceita a correção
          var el = document.getElementById('vlt-val-' + (campo.name || 'email'));
          if (el) {
            el.style.cursor = 'pointer';
            el.onclick = function () { campo.value = r.sugestao; aviso(campo, ''); };
          }
        } else if (!r.permitir) {
          aviso(campo, r.mensagem || 'E-mail inválido.', 'erro');
        } else {
          aviso(campo, '');
        }
      });
    });

    var form = campo.form;
    if (form && !form.dataset.vltVal) {
      form.dataset.vltVal = '1';
      form.addEventListener('submit', function (e) {
        var v = campo.value.trim();
        var r = cache[v];
        if (r && !r.permitir) {
          e.preventDefault();
          e.stopPropagation();
          aviso(campo, r.mensagem || 'E-mail inválido.', 'erro');
          campo.focus();
        }
      }, true);
    }
  }

  function varrer() {
    document.querySelectorAll('input[type="email"], input[name*="mail" i]').forEach(ligar);
  }

  varrer();
  new MutationObserver(varrer).observe(document.documentElement, { childList: true, subtree: true });
})();
