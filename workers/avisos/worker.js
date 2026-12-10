/**
 * avisos — canal de alertas por e-mail (Cloudflare Worker)
 * ========================================================================
 *
 * Um endereço HTTP que, quando chamado com o token certo, manda um e-mail
 * para você. As rotinas automáticas do toolkit (resumo semanal, resumo
 * mensal) usam este Worker para te avisar do resultado sem que você
 * precise abrir log nenhum.
 *
 * ENDPOINTS
 *
 *   POST /avisar
 *     header:  Authorization: Bearer <AVISO_TOKEN>
 *     corpo:   { "assunto": "...", "texto": "..." }
 *     resposta 200: { "enviado": true,  "id": "<id do Resend>" }
 *     resposta 4xx/5xx: { "enviado": false, "erro": "<motivo>" }
 *
 *   GET /saude
 *     Diz se o Worker está configurado (tem chave? tem token? qual destino?)
 *     sem nunca revelar o valor dos segredos. Use para conferir o deploy.
 *
 * CONFIGURAÇÃO (detalhes no README.md desta pasta)
 *
 *   vars    (wrangler.jsonc):  DESTINO        e-mail que recebe os avisos
 *                              REMETENTE      opcional, "Nome <email>"
 *   secrets (wrangler secret): RESEND_API_KEY chave da API do Resend
 *                              AVISO_TOKEN    senha que protege o /avisar
 *
 * POR QUE UM WORKER SEPARADO DO VALIDADOR ANTIFRAUDE
 *   O validador fica no caminho crítico do checkout: se ele engasgar, engasga
 *   venda. Este aqui só manda e-mail. São riscos de natureza diferente e não
 *   devem dividir o mesmo deploy — um erro bobo aqui não pode derrubar aquilo.
 *
 * POR QUE O RESEND E NÃO O "EMAIL SENDING" DA CLOUDFLARE
 *   O envio nativo da Cloudflare exige que o domínio seja uma zona DNS dentro
 *   da Cloudflare (é ela quem grava SPF e DKIM). Muita loja tem o DNS em outro
 *   lugar (registro.br, HostGator, etc.). O Resend, em modo de teste, envia
 *   pelo domínio dele, já verificado — funciona sem tocar no seu DNS.
 *
 *   A limitação, dita com clareza: em modo de teste o Resend SÓ entrega no
 *   e-mail com que a conta foi criada. Serve para alerta pessoal (o uso daqui)
 *   e NÃO serve para falar com cliente. Se um dia seu domínio estiver na
 *   Cloudflare, troque o corpo da função enviar() por env.EMAIL.send(...) e o
 *   resto deste arquivo continua igual.
 * ========================================================================
 */

const RESEND = 'https://api.resend.com/emails';

// Remetente padrão do modo de teste do Resend. O domínio resend.dev já é
// verificado por eles — por isso funciona sem nenhuma configuração de DNS.
// Se você verificar um domínio próprio no Resend, defina REMETENTE no
// wrangler.jsonc, por exemplo: "Alertas da Loja <alertas@sualoja.com.br>".
const REMETENTE_PADRAO = 'Alertas VTEX <onboarding@resend.dev>';

/** Resposta JSON com status HTTP. */
function json(dados, status = 200) {
  return Response.json(dados, { status });
}

/**
 * Compara o token recebido com o esperado em TEMPO CONSTANTE.
 *
 * Um `===` comum para de comparar no primeiro caractere diferente. Medindo o
 * tempo de resposta, um atacante consegue descobrir quantos caracteres do
 * início estavam certos e adivinhar o token um caractere por vez (timing
 * attack). Aqui percorremos sempre o token inteiro e acumulamos as diferenças
 * com XOR, então o tempo não depende de onde está o erro.
 */
function tokenConfere(recebido, esperado) {
  if (!esperado) return false; // sem token configurado, ninguém entra
  const a = new TextEncoder().encode(String(recebido || ''));
  const b = new TextEncoder().encode(String(esperado));
  if (a.length !== b.length) return false;
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a[i] ^ b[i];
  return dif === 0;
}

/**
 * O aviso chega como texto simples, que é o formato natural para quem escreve
 * de um script. Este HTML mínimo existe só para o e-mail não chegar como um
 * parágrafo único ilegível no celular: escapa os caracteres especiais e
 * preserva as quebras de linha (white-space: pre-wrap).
 */
function paraHtml(texto) {
  const escapado = String(texto)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;' +
         'font-size:15px;line-height:1.5;color:#1a1a1a;white-space:pre-wrap">' +
         escapado + '</div>';
}

/**
 * Envia o e-mail pela API do Resend. Devolve o id da mensagem.
 * Para trocar de provedor (SendGrid, Mailgun, Cloudflare Email), só esta
 * função precisa mudar.
 */
async function enviar(env, assunto, texto) {
  const r = await fetch(RESEND, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.REMETENTE || REMETENTE_PADRAO,
      to: [env.DESTINO],
      subject: assunto,
      text: texto,
      html: paraHtml(texto),
    }),
  });

  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) {
    // Repassa o motivo exato do Resend em vez de um "falhou" genérico. O erro
    // mais comum é o do modo de teste (DESTINO diferente do e-mail da conta
    // Resend), e sem a mensagem original ninguém descobre isso.
    throw new Error(corpo.message || `Resend respondeu ${r.status}`);
  }
  return corpo.id || '';
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    // Diagnóstico sem segredo: diz o que FALTA configurar, nunca o valor.
    if (url.pathname === '/saude') {
      return json({
        ok: true,
        tem_chave: Boolean(env.RESEND_API_KEY),
        tem_token: Boolean(env.AVISO_TOKEN),
        destino: env.DESTINO || '(nao configurado)',
      });
    }

    if (url.pathname !== '/avisar' || req.method !== 'POST') {
      return new Response('not found', { status: 404 });
    }

    // Autenticação por token no header Authorization: Bearer <token>.
    const auth = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!tokenConfere(auth, env.AVISO_TOKEN)) {
      // 404 em vez de 401, de propósito: quem tenta adivinhar o endereço não
      // recebe nem a confirmação de que ele existe.
      return new Response('not found', { status: 404 });
    }

    if (!env.RESEND_API_KEY || !env.DESTINO) {
      return json({ enviado: false, erro: 'worker sem chave ou sem destino' }, 500);
    }

    let corpo;
    try { corpo = await req.json(); }
    catch { return json({ enviado: false, erro: 'json invalido' }, 400); }

    // Limites de tamanho: evita que um script com bug mande um e-mail de
    // megabytes (ou que alguém com o token abuse do envio).
    const assunto = String(corpo.assunto || '').trim().slice(0, 200);
    const texto = String(corpo.texto || '').trim().slice(0, 20000);
    if (!assunto || !texto) {
      return json({ enviado: false, erro: 'faltou assunto ou texto' }, 400);
    }

    try {
      const id = await enviar(env, assunto, texto);
      return json({ enviado: true, id });
    } catch (e) {
      // 502: o problema foi no provedor de e-mail, não na sua requisição.
      return json({ enviado: false, erro: String(e.message || e) }, 502);
    }
  },
};
