/**
 * validador-core — núcleo de validação de e-mail (compartilhado pelo Worker e pelo higieniza.mjs)
 * Agnóstico de ambiente: não importa nada de node: nem de Workers.
 * Toda resolução DNS entra injetada via `resolver`.
 */

// ---------------------------------------------------------------------------
// 1. Listas de referência
// ---------------------------------------------------------------------------

/** Domínios descartáveis confirmados em ataques reais de card testing a uma loja VTEX.
 *
 *  Só entram aqui domínios verificados um a um pelo MX. Não confundir com a
 *  blocklist pública do disposable-email-domains: dos 11 domínios da onda de
 *  2026 nenhum constava lá, e o uorak.com — 510 pedidos da onda de 2024 —
 *  passava limpo por hostname e por IP, porque atende sob nome próprio.
 *
 *  NÃO incluir domínios só porque apareceram em pedidos negados: alguns rodam
 *  em Google Workspace, Microsoft 365, registrador ou Cloudflare. São
 *  empresas e clientes de verdade cujo cartão foi recusado — bloquear derruba
 *  venda. (O vigia-dominios.py classifica esses como PROVAVEL REAL.)
 *
 *  O minitts.net chegou a estar nessa lista de exceções e saiu. O MX
 *  dele é legítimo mesmo — isso só prova que quem montou o domínio pagou por
 *  hospedagem decente. Quem denuncia é o comportamento, que só apareceu ao
 *  cruzar com a API de Pagamentos: 7 endereços, 49 tentativas, 38 CARTÕES
 *  DIFERENTES, 7 CPFs e 7 nomes distintos, ZERO venda em 30 dias. Cliente
 *  real tem um cartão recusado, não treze. Todos no mesmo formato — 6 letras
 *  aleatórias + 4 dígitos (no formato abcdef1234).
 *
 *  Lição para as próximas exceções: MX limpo não absolve. Antes de poupar um
 *  domínio, conferir quantos cartões distintos ele queimou.
 */
export const DOMINIOS_DESCARTAVEIS = new Set([
  // onda de set-dez/2024
  'uorak.com',
  // onda de jul/2026 em diante
  'bocably.com', 'ittiv.com', 'koboywin.com', 'novelv.com', 'kikaga.com',
  'xelvo.me', 'temzo.tech', 'aquas.live', 'luhupo.com', 'archifun.com',
  'prodbits.com', 'hutdot.com', 'firemail.com.br',
  'bevriz.com', 'adosnan.com', 'nestvia.com', 'epaynine.com', 'dysonc.com',
  'joystill.com', 'playboot.com', 'fisedo.com', 'acoxs.com', 'buloan.com',
  'duvips.com', 'neplis.com', 'gosiper.com', 'gufum.com', 'bltiwd.com',
  'mailnull.com',
  // confirmado em 27/08/2026 pelo cruzamento com a API de Pagamentos
  'minitts.net',
  // serviços clássicos de e-mail temporário
  'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com',
  'yopmail.com', 'throwawaymail.com', 'trashmail.com', 'getnada.com',
  'temp-mail.org', 'sharklasers.com', 'maildrop.cc', 'dispostable.com',
  'mailnesia.com', 'fakeinbox.com', 'emailondeck.com', 'moakt.com',
]);

/** Hostnames de MX que servem varios dominios descartáveis de uma vez.
 *
 *  É o sinal mais durável dos três. O domínio muda toda semana e o IP
 *  rotaciona — mail.wabblywabble.com apareceu em 188.166.111.252 e em
 *  142.132.166.12 no mesmo dia. O hostname ficou parado.
 *
 *  Apurado sobre 2.322 pedidos negados de uma loja real:
 *    mail.wallywatts.com   -> bevriz, adosnan, nestvia, epaynine, dysonc,
 *                             joystill, playboot, hutdot
 *    mail.wabblywabble.com -> fisedo, acoxs, buloan, duvips, neplis,
 *                             ittiv, novelv, luhupo
 */
export const MX_HOSTS_DESCARTAVEIS = new Set([
  'mail.wallywatts.com',
  'mail.wabblywabble.com',
]);

/** IPs de MX conhecidos de infraestrutura descartável.
 *  Complementa a lista de hostnames: pega o servidor que atende sob nome
 *  proprio (mail.<dominio>.com) em vez de compartilhar hostname. */
export const MX_IPS_DESCARTAVEIS = new Set([
  '138.197.229.28',  // bocably, koboywin, archifun, prodbits, kikaga
  '188.166.111.252', // wabblywabble — ittiv, luhupo, fisedo, buloan, neplis
  '142.132.166.12',  // o mesmo mail.wabblywabble.com, outro IP: ele rotaciona
  '94.250.202.219',  // temzo.tech, aquas.live, gosiper.com
  '169.58.22.33',    // xelvo.me
  '46.101.111.206',  // mail.wallywatts.com — hutdot, bevriz, nestvia, dysonc
  '116.202.9.167',   // mail.wallywatts.com de novo — adosnan, epaynine, joystill
  '43.155.135.167',  // mail.gufum.com
  '95.216.191.158',  // mail.bltiwd.com
]);

/** Provedores legítimos de alto volume. Não bloqueiam, mas mudam o peso
 *  das heurísticas (um gmail com local-part estranho ainda é entregável). */
export const PROVEDORES_CONHECIDOS = new Set([
  'gmail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br',
  'live.com', 'msn.com', 'yahoo.com', 'yahoo.com.br', 'icloud.com', 'me.com',
  'bol.com.br', 'uol.com.br', 'terra.com.br', 'ig.com.br', 'globo.com',
  'globomail.com', 'r7.com', 'zipmail.com.br', 'oi.com.br', 'protonmail.com',
  'proton.me', 'aol.com', 'gmx.com', 'zoho.com',
]);

/** Prefixos institucionais: entregáveis, mas engajam mal e elevam risco
 *  de spam trap. Marcar, não excluir. */
export const PREFIXOS_ROLE = new Set([
  'contato', 'contact', 'vendas', 'sac', 'atendimento', 'financeiro',
  'comercial', 'suporte', 'support', 'admin', 'info', 'marketing',
  'compras', 'rh', 'faturamento', 'nfe', 'fiscal', 'diretoria',
  'no-reply', 'noreply', 'naoresponda', 'postmaster', 'abuse', 'webmaster',
]);

/** Erros de digitação frequentes em base brasileira. */
export const CORRECOES_DOMINIO = new Map(Object.entries({
  'gmai.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com',
  'gmial.com': 'gmail.com', 'gmail.cm': 'gmail.com', 'gnail.com': 'gmail.com',
  'gamil.com': 'gmail.com', 'gmail.com.br': 'gmail.com', 'gmaill.com': 'gmail.com',
  'hotmai.com': 'hotmail.com', 'hotmial.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com', 'hotmail.co': 'hotmail.com',
  'hotmaill.com': 'hotmail.com', 'homail.com': 'hotmail.com',
  'hotmail.com.b': 'hotmail.com.br', 'hormail.com': 'hotmail.com',
  'outlook.con': 'outlook.com', 'outllok.com': 'outlook.com',
  'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com',
  'yaho.com.br': 'yahoo.com.br', 'yahooo.com': 'yahoo.com',
  'yahoo.con': 'yahoo.com', 'yaho.com': 'yahoo.com',
  'bol.com': 'bol.com.br', 'uol.com': 'uol.com.br',
  'terra.com': 'terra.com.br', 'ig.com': 'ig.com.br',
  'icloud.con': 'icloud.com', 'iclould.com': 'icloud.com',
}));

/**
 * Assinatura de um ataque real (jan/2025): o bot montava o e-mail como
 * `nome.sobrenome<timestamp-unix>@gmail.com` e disparava no checkout.
 *
 *   fulano.silva1737730717@gmail.com     -> 2025-01-24 14:58:37
 *   beltrano.souza1737730643@gmail.com   -> 2025-01-24 14:57:23
 *
 * Medido na API da VTEX: 1.053 dos 1.066 pedidos negados daquele mes seguiam
 * esse formato, e TODOS os timestamps batiam com a data do proprio pedido.
 *
 * Nota importante: esse ataque usou gmail.com, nao dominio descartavel. Nem a
 * checagem de MX nem a lista de descartaveis nem o heuristico de gibberish
 * (que ignora local-part com ponto) pegavam qualquer um deles. Esta e a unica
 * regra que pega.
 *
 * Faixa aceita: 2020-01-01 a 2027-01-01. Restringir a epoch plausivel evita
 * confundir com telefone ou documento — testado contra 8.351 clientes reais da
 * base, zero falsos positivos.
 */
const EPOCH_MIN = 1577836800; // 2020-01-01
const EPOCH_MAX = 1798761600; // 2027-01-01

export function pontuarTimestamp(localPart) {
  const m = String(localPart).match(/\d{10}/);
  if (!m) return { suspeito: false, score: 0, motivo: null };
  const t = parseInt(m[0], 10);
  if (t < EPOCH_MIN || t > EPOCH_MAX) {
    return { suspeito: false, score: 0, motivo: null };
  }
  const quando = new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  return {
    suspeito: true,
    score: 80,
    motivo: `timestamp unix embutido no e-mail (${m[0]} = ${quando} UTC)`,
  };
}

/**
 * Gmail gerado em massa (onda de card testing de 26/10/2026).
 *
 * A onda de out/2026 trocou o temp-mail por Gmail, que passava pelo atalho de
 * provedor conhecido como VALIDO risco 0. Duas assinaturas:
 *   nome + sobrenome + 8 hex    joaomaria1b2a005d, pedroanaba0d3c33
 *   alias com + ou pontos       f.u.l.a.n.o.1.23+y8prr19r3o
 * Medido em 30/10/2026 contra os 12.140 cadastros da loja (4.766 Gmail): a
 * primeira pegou 91, todos criados a partir de 26/10 e todos do robô; a
 * segunda pegou 3, todos lixo. Zero cliente real nas duas.
 *
 * O sufixo exige letra E dígito: só dígito é "joaosilva19851234", gente. O
 * custo é deixar passar ~2% do robô, quando o hex sorteado sai sem letra.
 */
/**
 * A caixa de verdade por tras de um endereco Gmail.
 *
 * O Gmail ignora os pontos e tudo o que vem depois do "+":
 * "fula.no123@gmail.com", "f.u.lano123+x9@gmail.com" e
 * "fulano123@gmail.com" caem na MESMA caixa. Desde 31/10/2026 o robo
 * de card testing usa exatamente isso para ter um e-mail novo por tentativa
 * lendo o codigo de login em so quatro caixas. Comparar a blocklist pela
 * caixa faz um bloqueio pegar todas as grafias.
 *
 * Fora do Gmail devolve o endereco como veio: em outro provedor o ponto
 * pode fazer parte do nome da conta, e juntar seria bloquear outra pessoa.
 */
export function caixaGmail(email) {
  const e = String(email || '').trim().toLowerCase();
  const [local, dominio] = e.split('@');
  if (dominio !== 'gmail.com' && dominio !== 'googlemail.com') return e;
  return local.split('+')[0].replace(/\./g, '') + '@gmail.com';
}

export function pontuarGmailGerado(localPart, dominio) {
  if (dominio !== 'gmail.com' && dominio !== 'googlemail.com') {
    return { suspeito: false, score: 0, motivo: null };
  }
  const s = String(localPart).toLowerCase();
  const suf = s.slice(-8);
  if (/^[a-z]{4,}[0-9a-f]{8}$/.test(s) && /\d/.test(suf) && /[a-f]/.test(suf)) {
    return { suspeito: true, score: 100, motivo: 'Gmail gerado em massa (nome + 8 caracteres hex)' };
  }
  if (s.includes('+') || (s.match(/\./g) || []).length >= 4) {
    return { suspeito: true, score: 100, motivo: 'Gmail com alias (+ ou 4+ pontos)' };
  }
  return { suspeito: false, score: 0, motivo: null };
}

const VOGAIS = new Set('aeiou');
const RE_SINTAXE = /^[^\s@,;:"'()[\]\\<>]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

// ---------------------------------------------------------------------------
// 2. Heurística de local-part gerado por máquina
// ---------------------------------------------------------------------------

/**
 * Geradores de e-mail temporário produzem local-parts com alternância
 * consoante-vogal quase perfeita seguida de dígitos:
 *   hajaka5119  yagafib672  miyeme5195  giraf37560  neliwi2414
 * Nomes reais quebram essa alternância (encontros consonantais como
 * "thiago" -> "th", "brenno" -> "nn", pontos, sobrenomes).
 */
export function pontuarGibberish(localPart) {
  const s = String(localPart).toLowerCase();

  // Nome real quase sempre tem separador ou é curto demais pra medir.
  if (/[._+-]/.test(s)) return { suspeito: false, score: 0, motivo: null };

  const m = s.match(/^([a-z]{4,10})(\d{2,7})$/);
  if (!m) return { suspeito: false, score: 0, motivo: null };

  const [, letras, digitos] = m;

  // Mede alternância consoante/vogal
  let trocas = 0;
  for (let i = 1; i < letras.length; i++) {
    if (VOGAIS.has(letras[i]) !== VOGAIS.has(letras[i - 1])) trocas++;
  }
  const alternancia = trocas / (letras.length - 1);

  // Sem nenhuma vogal ou só vogais: também é artificial
  const temVogal = [...letras].some((c) => VOGAIS.has(c));
  if (!temVogal) {
    return { suspeito: true, score: 35, motivo: 'local-part sem vogais' };
  }

  let score = 0;
  const sinais = [];

  if (alternancia >= 0.85) {
    score += 30;
    sinais.push(`alternância CV ${(alternancia * 100).toFixed(0)}%`);
  } else if (alternancia >= 0.7) {
    score += 12;
    sinais.push(`alternância CV ${(alternancia * 100).toFixed(0)}%`);
  }

  // Assinatura do gerador do temp-mail.org: total exatamente 10 caracteres
  if (s.length === 10 && letras.length >= 5 && digitos.length >= 3) {
    score += 20;
    sinais.push('formato 10 chars (gerador conhecido)');
  }

  if (digitos.length >= 4) {
    score += 8;
    sinais.push(`${digitos.length} dígitos no fim`);
  }

  return {
    suspeito: score >= 30,
    score,
    motivo: sinais.length ? sinais.join(' + ') : null,
  };
}

// ---------------------------------------------------------------------------
// 3. Análise de domínio (com DNS)
// ---------------------------------------------------------------------------

/**
 * @param {string} dominio
 * @param {object} resolver - { resolveMx(d) => [{exchange,priority}], resolveIp(host) => [ip] }
 * @param {Map} cache - cache por domínio, compartilhado entre chamadas
 */
export async function analisarDominio(dominio, resolver, cache, listaDescartaveis) {
  if (cache.has(dominio)) return cache.get(dominio);

  const res = {
    temMx: false,
    mxHost: null,
    mxIps: [],
    mxDescartavel: false,
    mxHostDescartavel: false,
    naListaDescartaveis: DOMINIOS_DESCARTAVEIS.has(dominio)
      || (listaDescartaveis?.has(dominio) ?? false),
    erroDns: null,
  };

  try {
    const mx = await resolver.resolveMx(dominio);
    if (mx && mx.length) {
      res.temMx = true;
      mx.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
      res.mxHost = mx[0].exchange;

      // Hostname compartilhado: decide sem precisar resolver IP nenhum, e
      // continua valendo depois que o operador trocar de servidor.
      const host = String(res.mxHost || '').toLowerCase().replace(/\.$/, '');
      if (MX_HOSTS_DESCARTAVEIS.has(host)) {
        res.mxHostDescartavel = true;
        res.mxDescartavel = true;
      }

      // Só resolve IP se o domínio não for de provedor conhecido — economiza consultas
      if (!PROVEDORES_CONHECIDOS.has(dominio)) {
        try {
          res.mxIps = await resolver.resolveIp(res.mxHost);
          res.mxDescartavel = res.mxIps.some((ip) => MX_IPS_DESCARTAVEIS.has(ip));
        } catch (e) {
          // Engolir este erro fazia a falha de DNS ficar idêntica a um domínio
          // limpo: ittiv.com, novelv.com e luhupo.com — descartáveis conhecidos
          // — saíam sem nenhum motivo registrado. Agora a falha aparece.
          res.erroIp = e?.code || String(e?.message || e);
        }
      }
    }
  } catch (e) {
    res.erroDns = e?.code || String(e?.message || e);
  }

  cache.set(dominio, res);
  return res;
}

// ---------------------------------------------------------------------------
// 4. Validação completa
// ---------------------------------------------------------------------------

/**
 * Retorna { email, status, risco, motivos[], sugestao }
 * status: VALIDO | SUSPEITO | INVALIDO
 * risco: 0-100 (quanto maior, pior)
 */
export async function validarEmail(emailBruto, opts = {}) {
  const {
    resolver = null,
    cache = new Map(),
    listaDescartaveis = new Set(),
    engajamento = null, // { ultimaAbertura, ultimoClique, hardBounce, criadoEm }
  } = opts;

  const email = String(emailBruto || '').trim().toLowerCase();
  const motivos = [];
  let risco = 0;
  let sugestao = null;

  // --- sintaxe
  if (!email || !RE_SINTAXE.test(email) || (email.match(/@/g) || []).length !== 1) {
    return { email, status: 'INVALIDO', risco: 100, motivos: ['sintaxe inválida'], sugestao: null };
  }

  const [localPart, dominio] = email.split('@');

  if (localPart.length > 64 || dominio.length > 253) {
    return { email, status: 'INVALIDO', risco: 100, motivos: ['comprimento fora da RFC'], sugestao: null };
  }
  if (/\.\./.test(email) || localPart.startsWith('.') || localPart.endsWith('.')) {
    return { email, status: 'INVALIDO', risco: 100, motivos: ['ponto em posição inválida'], sugestao: null };
  }

  // --- typo de domínio
  if (CORRECOES_DOMINIO.has(dominio)) {
    sugestao = `${localPart}@${CORRECOES_DOMINIO.get(dominio)}`;
    return {
      email,
      status: 'INVALIDO',
      risco: 95,
      motivos: [`erro de digitação no domínio (provável: ${CORRECOES_DOMINIO.get(dominio)})`],
      sugestao,
    };
  }

  // --- role-based
  const prefixo = localPart.split(/[.+_-]/)[0];
  if (PREFIXOS_ROLE.has(prefixo) || PREFIXOS_ROLE.has(localPart)) {
    risco += 25;
    motivos.push('endereço institucional (role-based)');
  }

  // --- timestamp embutido (roda EM TODO DOMÍNIO, inclusive Gmail)
  const ts = pontuarTimestamp(localPart);
  if (ts.score > 0) {
    risco += ts.score;
    motivos.push(ts.motivo);
  }

  // --- Gmail gerado em massa
  const gg = pontuarGmailGerado(localPart, dominio);
  if (gg.score > 0) {
    risco += gg.score;
    motivos.push(gg.motivo);
  }

  // --- gibberish
  //
  // NÃO aplicar em provedor grande. Medido numa base real (8.351 contatos):
  // dos 17 cadastros-bot confirmados, ZERO usava Gmail, Hotmail,
  // Yahoo ou Outlook — todos estavam em domínio descartável. Já a heurística
  // marcava 16 clientes reais nesses provedores, porque nome brasileiro tem a
  // mesma alternância consoante-vogal que o gerador de temp-mail:
  // "marianalopes15" e "hajaka5119" pontuam igual.
  //
  // Aqui a regra custava 16 falsos positivos para zero bots barrados. E um
  // Gmail é entregável independente da cara do local-part — o gibberish só
  // faz sentido onde ele se soma ao domínio suspeito.
  const gib = PROVEDORES_CONHECIDOS.has(dominio)
    ? { score: 0, motivo: null }
    : pontuarGibberish(localPart);
  if (gib.score > 0) {
    risco += gib.score;
    motivos.push(`local-part gerado por máquina: ${gib.motivo}`);
  }

  // --- DNS
  if (resolver) {
    const d = await analisarDominio(dominio, resolver, cache, listaDescartaveis);

    if (d.erroDns === 'ENOTFOUND' || d.erroDns === 'ENODATA' || (!d.temMx && !d.erroDns)) {
      return {
        email,
        status: 'INVALIDO',
        risco: 100,
        motivos: [...motivos, 'domínio sem registro MX — não recebe e-mail'],
        sugestao: null,
      };
    }
    if (d.mxDescartavel) {
      risco += 70;
      motivos.push(d.mxHostDescartavel
        ? `MX em servidor de descartáveis conhecido (${d.mxHost})`
        : `MX em infraestrutura descartável (${d.mxIps.join(', ')})`);
    }
    if (d.naListaDescartaveis) {
      risco += 70;
      motivos.push('domínio em lista pública de descartáveis');
    }
    if (d.erroDns && d.erroDns !== 'ENOTFOUND' && d.erroDns !== 'ENODATA') {
      motivos.push(`DNS inconclusivo (${d.erroDns})`);
    }
    if (d.erroIp) {
      motivos.push(`não foi possível checar o IP do MX (${d.erroIp}) — checagem de infraestrutura descartável NÃO rodou`);
    }
  }

  // --- engajamento (só na higienização de base)
  if (engajamento) {
    if (engajamento.hardBounce) {
      return {
        email,
        status: 'INVALIDO',
        risco: 100,
        motivos: [...motivos, 'hard bounce registrado'],
        sugestao: null,
      };
    }
    const dias = engajamento.diasSemEngajar;
    if (typeof dias === 'number') {
      if (dias > 730) { risco += 40; motivos.push('sem engajar há mais de 2 anos'); }
      else if (dias > 365) { risco += 25; motivos.push('sem engajar há mais de 1 ano'); }
      else if (dias > 180) { risco += 10; motivos.push('sem engajar há mais de 6 meses'); }
    }
  }

  risco = Math.min(100, risco);
  const status = risco >= 70 ? 'INVALIDO' : risco >= 30 ? 'SUSPEITO' : 'VALIDO';

  return { email, status, risco, motivos, sugestao };
}
