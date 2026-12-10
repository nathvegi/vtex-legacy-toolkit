// ===========================================================================
// vtex-legacy-toolkit — aviso de intervalo entre tentativas de pagamento    (v6, 27/08/2026)
//
// O QUE FAZ
// A VTEX bloqueia uma nova tentativa de pagamento se ela vier antes do
// intervalo configurado (minimumPurchaseDowntimeSeconds = 120). O bloqueio
// funciona, mas e MUDO: o cliente ve o checkout falhar e acha que a loja
// quebrou. Este script mostra um popup explicando a espera, com contagem
// regressiva, e deixa um contador no canto da tela depois que o popup fecha.
//
// O QUE NAO FAZ (de proposito)
// Nao intercepta clique, nao chama preventDefault, nao mexe em botao de
// pagamento, nao desabilita nada. Foi a v2 do validador de e-mail que quebrou
// PicPay/Pix/Pagaleve fazendo isso. Aqui o script so observa e avisa. Se ele
// parar de funcionar, o pior que acontece e o cliente voltar a ficar sem
// aviso -- nunca uma compra travada. Quem bloqueia continua sendo a VTEX.
//
// MUDOU DA v1 PARA A v2
// 1. O contador nao reinicia mais a cada tentativa recusada. A v1 gravava a
//    hora a cada POST de pagamento, inclusive nos recusados com 429 -- entao
//    quem clicasse de novo via a contagem voltar para 02:00 e nunca chegava
//    ao fim. Uma tentativa recusada NAO comeca janela nova no servidor: a
//    janela segue correndo desde a tentativa que de fato passou. Agora so
//    abre janela nova quem nao tem janela aberta, ou uma transacao que a
//    VTEX aceitou (2xx).
// 2. Contador fixo no canto depois que o popup fecha, para o cliente nao
//    ficar sem referencia nenhuma.
// 3. Se a VTEX mandar o cabecalho Retry-After junto do 429, usamos o tempo
//    dela em vez do nosso chute.
// 4. Saiu a leitura de /api/checkout/pub/configuration/orderForm -- esse
//    endpoint nao existe (404), era chute meu e so sujava o console.
//
// MUDOU DA v2 PARA A v3
// 5. Visual: fonte sans declarada explicitamente (com font-family:inherit o
//    popup pegava a fonte do checkout e saia com cara de serifada) e os
//    emoji viraram SVG de traco, todos no mesmo grid, mesma espessura e
//    mesma cor. Emoji nunca fica coerente: cada sistema desenha do seu jeito.
// 6. Flag MOSTRAR_TEMPO, para esconder o numero exato se um dia quisermos.
//
// MUDOU DA v3 PARA A v4
// 7. Falso positivo no login. /api/payments/ estava no padrao de "tentativa
//    de pagamento", mas e por ali que o checkout busca os cartoes salvos do
//    cadastro assim que o cliente loga. Resultado: quem clicava em finalizar,
//    era mandado logar e logava, ja recebia o popup sem nunca ter tentado
//    pagar -- e insistindo, a compra passava normal, provando o alarme falso.
//    Agora /api/payments/ saiu do padrao e so POST conta como tentativa
//    (consulta e GET).
// 8. Corrigido "Illegal invocation": o wrapper do fetch repassava this puro,
//    que dentro de 'use strict' vem undefined quando alguem chama fetch(url)
//    solto. O fetch nativo recusa isso e toda chamada da pagina quebraria.
//
// MUDOU DA v4 PARA A v5
// 9. A janela de espera nao nasce mais no disparo da requisicao, so na
//    resposta. Esta era a causa de raiz do alarme falso: o cliente clicava
//    em finalizar pela PRIMEIRA vez e o script ja gravava a janela antes de
//    saber o resultado -- entao a propria tentativa legitima dele acendia o
//    popup. Agora so existe janela quando o servidor ACEITOU a transacao
//    (2xx, e ai a espera de fato comeca) ou quando RECUSOU com 429 (e ai a
//    espera ja estava correndo). Requisicao saindo nao significa nada.
//
// MUDOU DA v5 PARA A v6
// 10. Transacao aceita (2xx) nao abre mais janela. Caso que pegou isso: a
//     cliente escolheu PicPay, a transacao foi CRIADA, ela nao pagou e deu
//     voltar no navegador para escolher outro meio -- e ja voltava com o
//     aviso na tela. Criar transacao nao e o mesmo que compra concluida, e
//     trocar de meio de pagamento no mesmo pedido provavelmente nem e
//     barrado. Era chute meu, do mesmo tipo do item 9.
//
// SO O 429 CRIA JANELA
// Regra final, e vale como principio: o script so acredita em bloqueio que
// ele VIU acontecer -- resposta 429 do servidor. Nada de inferir espera a
// partir de requisicao que saiu, de transacao criada ou de qualquer outro
// sinal indireto. O preco e nao avisar antes do primeiro 429; o ganho e
// nunca mais mostrar contador para quem nao esta bloqueado. Depois do
// primeiro 429 o aviso segue aparecendo enquanto a espera correr, inclusive
// se a pessoa fechar o popup, navegar e voltar.
//
// POR QUE NAO GRAVAMOS NO DISPARO
// Tentador, mas errado: no disparo nao se sabe se a compra vai passar, vai
// ser recusada por saldo, ou vai cair no bloqueio de intervalo. Cada um
// desses tem efeito diferente sobre a janela do servidor, e so a resposta
// diz qual foi. Gravar antes e chutar -- e o chute errado aparece como
// popup na cara de quem nao fez nada.
//
// SOBRE MOSTRAR O TEMPO (MOSTRAR_TEMPO)
// Mostrar a contagem nao entrega segredo nenhum: o intervalo ja e medivel
// por quem tentar duas vezes com um cronometro, e o popup so existe no
// navegador -- bot que fala direto com a API nunca renderiza esta tela.
// Alem disso o valor esta no proprio checkout6-custom.js, que e publico.
// Saber o numero tambem nao ajuda a burlar: o 429 continua barrando igual,
// no servidor. Quem perde com o numero escondido e o cliente de verdade,
// que era justamente o motivo deste script existir. Por isso o padrao e
// true. Se um dia quiser esconder, mude para false -- o popup continua
// aparecendo, so sem o cronometro.
//
// Cole NO FIM do checkout6-custom.js, depois do validador de e-mail.
// ===========================================================================
(function () {
  'use strict';

  // --- ajuste aqui ---------------------------------------------------------
  // Tem que bater com o minimumPurchaseDowntimeSeconds da VTEX.
  // Conferido em 27/08/2026: 120. Se mudar la, mude aqui.
  var INTERVALO_SEGUNDOS = 120;

  // true  = mostra a contagem exata (02:00, 01:44...) -- melhor para o cliente
  // false = so "aguarde alguns instantes", sem numero na tela
  // Ver a nota SOBRE MOSTRAR O TEMPO no cabecalho antes de mudar.
  var MOSTRAR_TEMPO = true;

  var DEBUG = false;             // true = loga no console o que o script ve
  // -------------------------------------------------------------------------

  var CHAVE = 'vlt_ultima_tentativa';
  var aberto = false;
  var jaAvisou = false;          // so mostra o contador de canto depois do popup
  var zeradoEm = 0;              // quando a espera acabou, para sumir o contador

  // URLs que representam "o cliente mandou pagar".
  // NAO inclua /api/payments/ aqui: ao logar, o checkout busca os cartoes
  // salvos do cadastro nesse caminho. A v3 contava isso como tentativa de
  // pagamento, abria a janela de 120s e mostrava o popup para quem tinha
  // acabado de fazer login sem nunca ter tentado pagar.
  var URL_TENTATIVA = /(orderForm\/[^/]+\/transaction|gatewayCallback|gateway\/pub\/transactions)/i;
  // Segunda trava contra falso positivo: mandar pagar e sempre POST. Consulta
  // (cartao salvo, dados do perfil, resumo do pedido) e GET e nao conta.
  function ehInicioDePagamento(url, metodo) {
    return URL_TENTATIVA.test(url) &&
           String(metodo || 'GET').toUpperCase() === 'POST';
  }

  // ASSINATURA CONFIRMADA na loja em 27/08/2026:
  //   POST /api/checkout/pub/orderForm/<id>/transaction  ->  429 Too Many Requests
  //   checkout-ui v6.151.4 loga workflowInstance 'start-transaction-error', status 429
  // O bloqueio NAO devolve mensagem de texto, devolve so o 429. O status
  // sozinho ja basta; o padrao abaixo e rede de seguranca, caso a VTEX passe
  // a mandar texto ou outro status.
  var PADRAO_INTERVALO =
    /(intervalo|interval|aguarde|wait a|too many|too frequent|frequen|rate.?limit|tentativas|attempts|try again)/i;

  // --- memoria da janela de espera ------------------------------------------
  function segundosRestantes() {
    var t;
    try { t = parseInt(localStorage.getItem(CHAVE), 10); } catch (e) { return 0; }
    if (!t) return 0;
    var falta = Math.ceil(INTERVALO_SEGUNDOS - (Date.now() - t) / 1000);
    return falta > 0 ? falta : 0;
  }

  // forcar = true reinicia a contagem do zero. Sem forcar, uma janela que ja
  // esta correndo e preservada -- e o que impede o contador de reiniciar a
  // cada tentativa recusada.
  function gravarTentativa(forcar) {
    if (!forcar && segundosRestantes() > 0) {
      if (DEBUG) console.log('[vlt-espera] janela ja aberta, contagem preservada');
      return;
    }
    try { localStorage.setItem(CHAVE, String(Date.now())); } catch (e) {}
    zeradoEm = 0;
  }

  // Ajusta a janela para terminar em N segundos (usado com o Retry-After).
  function definirRestante(s) {
    try {
      localStorage.setItem(CHAVE, String(Date.now() - (INTERVALO_SEGUNDOS - s) * 1000));
    } catch (e) {}
    zeradoEm = 0;
  }

  function lerRetryAfter(valor) {
    var n = parseInt(valor, 10);
    return (!isNaN(n) && n > 0 && n <= 3600) ? n : 0;
  }

  function mmss(s) {
    var m = Math.floor(s / 60), r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  // --- icones ---------------------------------------------------------------
  // SVG de traco, desenhados no mesmo grid de 24px, mesma espessura e mesma
  // cor (herdada do CSS). Emoji foi trocado por isto porque cada sistema
  // desenha o emoji do seu jeito -- no Windows saem coloridos e desalinhados,
  // e nunca combinam entre si.
  var TRACOS = { cartao: 0, escudo: 0, check: 0, relogio: 0, fechar: 0 };
  TRACOS.cartao  = '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20"/>';
  TRACOS.escudo  = '<path d="M12 21.5s7.5-3.6 7.5-9.5V5.6L12 2.5 4.5 5.6v6.4c0 5.9 7.5 9.5 7.5 9.5z"/>' +
                   '<path d="M9 12l2.2 2.2L15 10.4"/>';
  TRACOS.check   = '<circle cx="12" cy="12" r="9.2"/><path d="M8.2 12.3l2.6 2.6 5-5.2"/>';
  TRACOS.relogio = '<circle cx="12" cy="12" r="9.2"/><path d="M12 6.6V12l3.6 2.1"/>';
  TRACOS.fechar  = '<path d="M6 6l12 12M18 6L6 18"/>';

  function icone(nome, tamanho) {
    return '<svg class="vlt-icone" width="' + tamanho + '" height="' + tamanho + '" ' +
           'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
           TRACOS[nome] + '</svg>';
  }

  // --- estilo ---------------------------------------------------------------
  // Fonte declarada explicitamente: com font-family:inherit o popup pegava a
  // fonte do checkout e saia com cara de serifada.
  var FONTE = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";

  var CSS =
    '#vlt-espera-fundo,#vlt-espera-fundo *,#vlt-espera-etiqueta,#vlt-espera-etiqueta *' +
    '{font-family:' + FONTE + ';-webkit-font-smoothing:antialiased;' +
    '-moz-osx-font-smoothing:grayscale;box-sizing:border-box}' +
    '#vlt-espera-fundo .vlt-icone,#vlt-espera-etiqueta .vlt-icone' +
    '{flex:0 0 auto;display:block}' +
    '#vlt-espera-fundo{position:fixed;top:0;left:0;right:0;bottom:0;' +
    'background:rgba(20,28,48,.5);z-index:2147483000;display:flex;align-items:center;' +
    'justify-content:center;padding:16px}' +
    '#vlt-espera-caixa{background:#fff;border-radius:16px;max-width:456px;width:100%;' +
    'padding:34px 30px 26px;box-shadow:0 24px 64px rgba(16,24,44,.28);position:relative;' +
    'text-align:center}' +
    '#vlt-espera-x{position:absolute;top:14px;right:14px;background:none;border:0;' +
    'color:#98a3b8;cursor:pointer;padding:6px;line-height:0;border-radius:6px}' +
    '#vlt-espera-x:hover{background:#f1f3f8;color:#5a6478}' +
    '#vlt-espera-relogio{width:58px;height:58px;border-radius:50%;' +
    'border:2.5px solid #f2a33c;display:flex;align-items:center;justify-content:center;' +
    'margin:0 auto 20px;color:#f2a33c}' +
    '#vlt-espera-caixa h3{font-size:20px;font-weight:700;color:#141c2e;' +
    'letter-spacing:-.3px;margin:0 0 6px;line-height:1.3}' +
    '#vlt-espera-caixa .vlt-sub{font-size:14px;font-weight:600;color:#141c2e;' +
    'margin:0 0 16px;letter-spacing:-.1px}' +
    '.vlt-linha{display:flex;align-items:center;gap:12px;background:#f5f7fb;' +
    'border-radius:10px;padding:14px 16px;margin-bottom:8px;text-align:left;' +
    'font-size:14px;color:#48546b;line-height:1.4;letter-spacing:-.1px}' +
    '.vlt-linha .vlt-icone{color:#8794ad}' +
    '#vlt-espera-ok{width:100%;margin-top:16px;background:#1b3bd4;color:#fff;border:0;' +
    'border-radius:8px;padding:16px;font-size:15px;font-weight:600;cursor:pointer;' +
    'letter-spacing:-.1px;transition:background .15s}' +
    '#vlt-espera-ok:hover{background:#1530a8}' +
    // contador de canto, para quem fechou o popup
    '#vlt-espera-etiqueta{position:fixed;right:20px;bottom:20px;z-index:2147482000;' +
    'background:#141c2e;color:#fff;border-radius:10px;padding:13px 17px;font-size:14px;' +
    'font-weight:600;letter-spacing:-.1px;box-shadow:0 10px 30px rgba(16,24,44,.3);' +
    'cursor:pointer;display:flex;align-items:center;gap:9px;max-width:calc(100vw - 40px)}' +
    '#vlt-espera-etiqueta .vlt-icone{color:#f2a33c}' +
    '#vlt-espera-etiqueta.vlt-pronto{background:#12805a}' +
    '#vlt-espera-etiqueta.vlt-pronto .vlt-icone{color:#7fe3bd}' +
    '@media(max-width:600px){#vlt-espera-etiqueta{left:16px;right:16px;bottom:16px;' +
    'justify-content:center}#vlt-espera-caixa{padding:30px 20px 22px}}';

  function injetarCss() {
    if (document.getElementById('vlt-espera-css')) return;
    var s = document.createElement('style');
    s.id = 'vlt-espera-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  // --- popup ----------------------------------------------------------------
  function fechar() {
    var f = document.getElementById('vlt-espera-fundo');
    if (f && f.parentNode) f.parentNode.removeChild(f);
    aberto = false;
    atualizarEtiqueta();   // ao fechar, o contador de canto assume
  }

  function abrir() {
    if (aberto || !document.body) return;
    aberto = true;
    jaAvisou = true;
    injetarCss();
    tirarEtiqueta();

    var fundo = document.createElement('div');
    fundo.id = 'vlt-espera-fundo';
    fundo.innerHTML =
      '<div id="vlt-espera-caixa" role="dialog" aria-modal="true">' +
        '<button id="vlt-espera-x" aria-label="Fechar">' + icone('fechar', 20) + '</button>' +
        '<div id="vlt-espera-relogio">' + icone('relogio', 30) + '</div>' +
        '<h3>Aguarde para finalizar a compra</h3>' +
        '<p class="vlt-sub">Por que preciso aguardar?</p>' +
        '<div class="vlt-linha">' + icone('cartao', 22) +
          '<span>Uma tentativa de pagamento foi realizada recentemente</span></div>' +
        '<div class="vlt-linha">' + icone('escudo', 22) +
          '<span>Por seguranca, aguarde alguns instantes antes de tentar novamente</span></div>' +
        '<div class="vlt-linha">' + icone('check', 22) +
          '<span id="vlt-espera-msg">Voce podera finalizar a sua compra normalmente em breve!</span></div>' +
        '<button id="vlt-espera-ok">Entendi, irei aguardar</button>' +
      '</div>';
    document.body.appendChild(fundo);

    document.getElementById('vlt-espera-x').onclick = fechar;
    document.getElementById('vlt-espera-ok').onclick = fechar;
    fundo.onclick = function (ev) { if (ev.target === fundo) fechar(); };

    pintarPopup();
  }

  function pintarPopup() {
    var msg = document.getElementById('vlt-espera-msg');
    var ok = document.getElementById('vlt-espera-ok');
    if (!msg || !ok) return;
    var s = segundosRestantes();
    if (s > 0) {
      msg.textContent = MOSTRAR_TEMPO
        ? 'Voce podera finalizar a sua compra em ' + mmss(s)
        : 'Voce podera finalizar a sua compra normalmente em instantes';
      ok.textContent = 'Entendi, irei aguardar';
    } else {
      msg.textContent = 'Pronto! Ja pode tentar novamente.';
      ok.textContent = 'Tentar novamente';
    }
  }

  // --- contador de canto ----------------------------------------------------
  function tirarEtiqueta() {
    var e = document.getElementById('vlt-espera-etiqueta');
    if (e && e.parentNode) e.parentNode.removeChild(e);
  }

  function atualizarEtiqueta() {
    if (aberto || !jaAvisou || !document.body) { tirarEtiqueta(); return; }

    var s = segundosRestantes();

    // Acabou a espera: avisa em verde por alguns segundos e some.
    if (s <= 0) {
      if (!zeradoEm) zeradoEm = Date.now();
      if (Date.now() - zeradoEm > 8000) { tirarEtiqueta(); return; }
    }

    injetarCss();
    var e = document.getElementById('vlt-espera-etiqueta');
    if (!e) {
      e = document.createElement('div');
      e.id = 'vlt-espera-etiqueta';
      e.onclick = abrir;
      document.body.appendChild(e);
    }
    if (s > 0) {
      e.className = '';
      e.innerHTML = icone('relogio', 20) + '<span>' +
                    (MOSTRAR_TEMPO ? 'Aguarde ' + mmss(s) + ' para finalizar a compra'
                                   : 'Aguarde alguns instantes para finalizar a compra') +
                    '</span>';
    } else {
      e.className = 'vlt-pronto';
      e.innerHTML = icone('check', 20) +
                    '<span>Pronto! Ja pode finalizar sua compra</span>';
    }
  }

  // --- relogio unico --------------------------------------------------------
  var ultimaTela = '';
  function tique() {
    // gatilho preventivo: chegou no pagamento com espera correndo
    var tela = location.hash || '';
    if (tela !== ultimaTela) {
      ultimaTela = tela;
      if (/payment/i.test(tela) && segundosRestantes() > 3) abrir();
    }
    if (aberto) pintarPopup();
    atualizarEtiqueta();
  }
  setInterval(tique, 1000);

  // --- gatilho reativo (a tentativa voltou com erro) -------------------------
  function analisarResposta(url, status, corpo, retryAfter) {
    if (!URL_TENTATIVA.test(url)) return;

    // Transacao aceita (2xx) NAO abre janela -- ver a nota SO O 429 CRIA
    // JANELA, no cabecalho.
    var falhou = status === 0 || status >= 400;
    if (!falhou) return;

    var texto = (corpo || '').slice(0, 4000);
    if (DEBUG) console.log('[vlt-espera] falha', status, url, texto);

    if (status === 429 || PADRAO_INTERVALO.test(texto)) {
      // Recusa NAO reinicia a contagem. Se a VTEX disser quanto falta, usamos
      // o numero dela; senao, mantemos a janela que ja estava correndo.
      var ra = lerRetryAfter(retryAfter);
      if (ra) definirRestante(ra);
      else if (segundosRestantes() <= 0) gravarTentativa(true);  // sem janela: assume agora
      abrir();
    }
  }

  // fetch
  if (window.fetch) {
    var fetchOriginal = window.fetch;
    window.fetch = function (entrada, opcoes) {
      var url = (typeof entrada === 'string') ? entrada : (entrada && entrada.url) || '';
      var metodo = (opcoes && opcoes.method) ||
                   (typeof entrada === 'object' && entrada && entrada.method) || 'GET';
      // Apenas observa. A janela NAO comeca aqui -- ver a nota
      // POR QUE NAO GRAVAMOS NO DISPARO, no cabecalho.
      if (DEBUG && ehInicioDePagamento(url, metodo)) {
        console.log('[vlt-espera] tentativa detectada (fetch):', url);
      }
      // this || window: dentro de 'use strict', quem chama fetch(url) solto
      // deixa this undefined, e o fetch nativo recusa isso com "Illegal
      // invocation" -- quebrando toda chamada de fetch da pagina.
      return fetchOriginal.apply(this || window, arguments).then(function (resposta) {
        if (!URL_TENTATIVA.test(url)) return resposta;
        var ra = '';
        try { ra = resposta.headers.get('Retry-After') || ''; } catch (e) {}
        if (resposta.ok) {
          analisarResposta(url, resposta.status, '', ra);
        } else {
          try {
            resposta.clone().text().then(function (t) {
              analisarResposta(url, resposta.status, t, ra);
            });
          } catch (e) { analisarResposta(url, resposta.status, '', ra); }
        }
        return resposta;
      });
    };
  }

  // XMLHttpRequest (o checkout legado usa muito)
  var abrirXhr = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (metodo, url) {
    this.__vltUrl = url || '';
    this.__vltMetodo = metodo || 'GET';
    return abrirXhr.apply(this, arguments);
  };
  var enviarXhr = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    var xhr = this;
    var url = xhr.__vltUrl || '';
    if (URL_TENTATIVA.test(url)) {
      // Apenas observa. A janela so nasce na RESPOSTA, em analisarResposta.
      if (DEBUG && ehInicioDePagamento(url, xhr.__vltMetodo)) {
        console.log('[vlt-espera] tentativa detectada (xhr):', url);
      }
      xhr.addEventListener('loadend', function () {
        var corpo = '', ra = '';
        try {
          corpo = (xhr.responseType === '' || xhr.responseType === 'text') ? xhr.responseText : '';
        } catch (e) {}
        try { ra = xhr.getResponseHeader('Retry-After') || ''; } catch (e) {}
        analisarResposta(url, xhr.status, corpo, ra);
      });
    }
    return enviarXhr.apply(this, arguments);
  };

  tique();

  // --- atalhos para testar no DevTools --------------------------------------
  // Nao fazem nada sozinhos; so existem para voce chamar no console.
  window.vltEspera = {
    ver: function () { fechar(); gravarTentativa(true); abrir(); },
    fechar: fechar,
    marcar: function () { gravarTentativa(true); },
    limpar: function () {
      try { localStorage.removeItem(CHAVE); } catch (e) {}
      jaAvisou = false; zeradoEm = 0;
      fechar(); tirarEtiqueta();
    },
    // Refaz o caminho reativo com o 429 real, sem gastar um pedido de verdade.
    testarReativo: function () {
      analisarResposta('/api/checkout/pub/orderForm/TESTE/transaction', 429, '', '');
      return aberto ? 'popup abriu -- caminho reativo OK'
                    : 'popup NAO abriu -- me avise';
    },
    // Confere que uma recusa nao reinicia a contagem.
    testarNaoReinicia: function () {
      var antes = segundosRestantes();
      analisarResposta('/api/checkout/pub/orderForm/TESTE/transaction', 429, '', '');
      var depois = segundosRestantes();
      return 'antes ' + antes + 's -> depois ' + depois + 's | ' +
             (depois <= antes ? 'OK, nao reiniciou' : 'FALHOU, reiniciou');
    },
    faltam: segundosRestantes,
    intervalo: function () { return INTERVALO_SEGUNDOS; },
    debug: function (v) { DEBUG = v !== false; return DEBUG; }
  };
  console.log('[vlt-espera] v6 ativa. Teste com: vltEspera.ver()');
})();
