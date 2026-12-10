/**
 * validador — Worker antifraude para o checkout da VTEX legacy (Checkout 6)
 * ========================================================================
 *
 * Chamado pelos snippets de checkout/ (colados no checkout6-custom.js) e
 * pelos scripts do toolkit. Guia completo de deploy: README.md desta pasta.
 *
 * ENDPOINTS
 *
 *   POST /validar          { "email": "..." }
 *     -> { permitir, status, risco, motivos[], sugestao, mensagem }
 *     status: VALIDO | SUSPEITO | INVALIDO | TYPO | BLOQUEADO | ERRO
 *
 *   POST /validar-cpf      { "cpf": "..." }
 *     -> { permitir, status, ... }   compara o SHA-256 do CPF com a blocklist
 *
 *   POST /tentativa-cartao { "email", "bin", "finais", "consultar" }
 *     -> { permitir, status, cartoes, motivos, mensagem }
 *     conta tentativas de pagamento por IP (teto por hora) e, se receber
 *     bin+finais, cartões distintos por e-mail.
 *
 *   GET  /stats[?dias=N]   contadores do dia (ou dos últimos N dias, até 30),
 *     modos ativos e redes (ASN) que chegaram ao checkout. Se a variável
 *     STATS_TOKEN existir, exige "Authorization: Bearer <token>".
 *
 * PRINCÍPIO: FALHA ABERTA. Qualquer erro inesperado devolve permitir:true com
 * status ERRO. Um bug no antifraude nunca pode derrubar todas as vendas.
 *
 * CONFIGURAÇÃO (wrangler.jsonc)
 *   KV "CACHE"           cache de DNS, blocklists, contadores
 *   ORIGENS_PERMITIDAS   domínios da loja (CORS)
 *   CARTAO_MODO          "observar" | "bloquear"  (teto por IP / cartões)
 *   ASN_MODO             "observar" | "bloquear"  (tráfego de datacenter)
 *   STATS_TOKEN          (secret, opcional) protege o /stats
 *
 * Diferença crítica para o script local (higieniza.mjs): Workers NÃO têm
 * node:dns. Toda resolução aqui é DNS-over-HTTPS contra a Cloudflare.
 * ========================================================================
 */

import {
  MX_IPS_DESCARTAVEIS,
  MX_HOSTS_DESCARTAVEIS,
  DOMINIOS_DESCARTAVEIS,
  PROVEDORES_CONHECIDOS,
  CORRECOES_DOMINIO,
  PREFIXOS_ROLE,
  caixaGmail,
  pontuarGibberish,
  pontuarGmailGerado,
  pontuarTimestamp,
} from './validador-core.mjs';

const DOH = 'https://cloudflare-dns.com/dns-query';
const TTL_CACHE = 60 * 60 * 24 * 7; // 7 dias
const RE_SINTAXE = /^[^\s@,;:"'()[\]\\<>]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

// --- DNS over HTTPS --------------------------------------------------------
async function consultaDoh(nome, tipo) {
  const r = await fetch(`${DOH}?name=${encodeURIComponent(nome)}&type=${tipo}`, {
    headers: { accept: 'application/dns-json' },
    cf: { cacheTtl: 3600, cacheEverything: true },
  });
  if (!r.ok) throw new Error(`DoH ${r.status}`);
  const j = await r.json();
  return (j.Answer || []).filter((a) => a.type === (tipo === 'MX' ? 15 : 1));
}

async function analisarDominioDoh(dominio, env) {
  const chave = `dom:${dominio}`;
  const emCache = await env.CACHE.get(chave, 'json');
  if (emCache) return emCache;

  const res = { temMx: false, mxHost: null, mxIps: [], mxDescartavel: false, erro: null };
  try {
    const mx = await consultaDoh(dominio, 'MX');
    if (mx.length) {
      res.temMx = true;
      // "10 mail.exemplo.com." -> "mail.exemplo.com"
      const ordenado = mx
        .map((a) => { const [p, h] = a.data.trim().split(/\s+/); return { p: +p, h: h.replace(/\.$/, '') }; })
        .sort((a, b) => a.p - b.p);
      res.mxHost = ordenado[0].h;

      // Hostname compartilhado decide antes do IP e sobrevive a rotacao dele.
      if (MX_HOSTS_DESCARTAVEIS.has(res.mxHost.toLowerCase())) {
        res.mxDescartavel = true;
      }

      if (!res.mxDescartavel && !PROVEDORES_CONHECIDOS.has(dominio)) {
        const a = await consultaDoh(res.mxHost, 'A');
        res.mxIps = a.map((x) => x.data);
        res.mxDescartavel = res.mxIps.some((ip) => MX_IPS_DESCARTAVEIS.has(ip));
      }
    }
  } catch (e) {
    res.erro = String(e.message || e);
  }

  // Só cacheia resultado conclusivo — erro transitório não vira verdade por 7 dias
  if (!res.erro) {
    await env.CACHE.put(chave, JSON.stringify(res), { expirationTtl: TTL_CACHE });
  }
  return res;
}

// --- blocklists nominais ---------------------------------------------------
// Duas listas mantidas em KV, alimentadas pelo bloquear.mjs:
//   blocklist-emails  ->  ["fulano@gmail.com", ...]   e-mail exato
//   blocklist-cpfs    ->  ["<sha256>", ...]           hash, nunca o CPF
//
// Por que hash so no CPF: CPF e dado sensivel e a lista nao precisa dele em
// claro para funcionar -- comparamos hash com hash, e quem puser a mao na KV
// nao encontra CPF nenhum. O e-mail fica em claro porque ele ja precisa ser
// comparado contra typo e dominio, e trafega inteiro no orderForm de qualquer
// forma.
//
// Alcance honesto: isto so pega quem passa pelo navegador. Bot que fala direto
// com a API da VTEX nao executa o checkout e nao chega aqui. E o CPF so e
// visto quando digitado -- cliente com cadastro tem o campo preenchido pelo
// perfil e o orderForm devolve mascarado ("***50"). Na pratica isso cobre o
// cadastro novo, que e justamente o caminho de quem inventa um e-mail por
// tentativa.
async function sha256Hex(texto) {
  const bytes = new TextEncoder().encode(texto);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Mensagem neutra de proposito: nao confirma ao fraudador qual dado foi
// reconhecido, e da uma saida para o caso de falso positivo em cliente real.
// Ajuste o canal de atendimento ao da sua loja.
const MSG_BLOQUEIO =
  'Não foi possível continuar com esses dados. Fale com o nosso atendimento que a gente resolve.';

// Le uma lista da KV sem deixar que um conteudo torto derrube o resto.
//
// Num caso real, a blocklist-emails subiu como [fulano@gmail.com], sem aspas --
// o PowerShell tinha comido as aspas duplas do comando. O get('json') estourou,
// a excecao subiu ate o handler, e o handler (que por principio libera a venda
// quando algo quebra) passou a liberar TODO MUNDO: descartavel, typo, timestamp,
// tudo. Uma chave torta desligava o validador inteiro em silencio.
// Agora lista ilegivel e so uma lista que nao casa com ninguem.
async function lerLista(chave, env) {
  try {
    const lista = await env.CACHE.get(chave, 'json');
    return Array.isArray(lista) ? lista : null;
  } catch (e) {
    console.log(`[validador] ${chave} ilegivel na KV: ${e.message}`);
    return null;
  }
}

async function naBlocklist(chave, valor, env) {
  const lista = await lerLista(chave, env);
  return !!lista && lista.includes(valor);
}

// E-mail compara pela CAIXA, nao pelo texto: bloquear fulano123@gmail.com
// pega tambem "fula.no123" e "f.u.lano123+x9". Ver caixaGmail.
async function emailNaBlocklist(email, env) {
  const lista = await lerLista('blocklist-emails', env);
  if (!lista) return false;
  const caixa = caixaGmail(email);
  return lista.some((x) => x === email || caixaGmail(x) === caixa);
}

async function validarCpf(cpfBruto, env) {
  const digitos = String(cpfBruto || '').replace(/\D/g, '');

  // Campo pela metade enquanto a pessoa digita: nao e assunto nosso.
  if (digitos.length !== 11) {
    return { permitir: true, status: 'IGNORADO', risco: 0, motivos: ['cpf incompleto'] };
  }

  if (await naBlocklist('blocklist-cpfs', await sha256Hex(digitos), env)) {
    return {
      permitir: false, status: 'BLOQUEADO', risco: 100,
      motivos: ['cpf na blocklist'], mensagem: MSG_BLOQUEIO,
    };
  }
  return { permitir: true, status: 'VALIDO', risco: 0, motivos: [] };
}

// --- validação -------------------------------------------------------------
async function validar(emailBruto, env) {
  const email = String(emailBruto || '').trim().toLowerCase();
  const motivos = [];
  let risco = 0;

  if (!email || !RE_SINTAXE.test(email) || (email.match(/@/g) || []).length !== 1) {
    return { permitir: false, status: 'INVALIDO', risco: 100, motivos: ['sintaxe inválida'], sugestao: null };
  }

  // E-mail nominalmente bloqueado. Vem logo depois da sintaxe: e a checagem
  // mais barata de todas e nao depende de DNS nem de heuristica.
  if (await emailNaBlocklist(email, env)) {
    return {
      permitir: false, status: 'BLOQUEADO', risco: 100,
      motivos: ['e-mail na blocklist'], sugestao: null, mensagem: MSG_BLOQUEIO,
    };
  }

  const [localPart, dominio] = email.split('@');

  if (CORRECOES_DOMINIO.has(dominio)) {
    const corrigido = `${localPart}@${CORRECOES_DOMINIO.get(dominio)}`;
    return {
      permitir: false, status: 'TYPO', risco: 95,
      motivos: ['erro de digitação no domínio'],
      sugestao: corrigido,
      mensagem: `Você quis dizer ${corrigido}?`,
    };
  }

  // Dominio descartavel confirmado. Vem antes de tudo: e a checagem mais
  // barata (sem DNS) e a unica que pega quem atende sob nome proprio, como o
  // uorak.com -- 510 pedidos da onda de 2024, invisivel para hostname e IP.
  if (DOMINIOS_DESCARTAVEIS.has(dominio)) {
    return {
      permitir: false, status: 'INVALIDO', risco: 100,
      motivos: ['dominio de e-mail temporario'], sugestao: null,
      mensagem: 'Use um e-mail permanente para receber seu pedido.',
    };
  }

  // Timestamp unix embutido no local-part. Precisa vir ANTES do atalho de
  // provedor conhecido: o ataque de janeiro/2025 usou gmail.com, e passava
  // limpo por MX, lista de descartáveis e gibberish. Esta é a única camada
  // que o pega. Medido: 1.053 acertos, 0 falsos positivos em 8.351 clientes.
  const tsp = pontuarTimestamp(localPart);
  if (tsp.score > 0) {
    return {
      permitir: false, status: 'INVALIDO', risco: 100,
      motivos: [tsp.motivo], sugestao: null,
      mensagem: 'Confere o e-mail digitado?',
    };
  }

  // Gmail gerado em massa (onda de out/2026). Pelo mesmo motivo do timestamp,
  // vem antes do atalho de provedor conhecido, senão nunca roda. Ver
  // pontuarGmailGerado: 94 acertos, 0 clientes reais em 12.140 cadastros.
  const gg = pontuarGmailGerado(localPart, dominio);
  if (gg.score > 0) {
    return {
      permitir: false, status: 'INVALIDO', risco: 100,
      motivos: [gg.motivo], sugestao: null,
      mensagem: 'Confere o e-mail digitado?',
    };
  }

  // Provedor conhecido: caminho rápido, sem DNS e SEM heurística de gibberish.
  //
  // Simulado sobre uma base real (8.351 contatos): com o corte em 45 esta
  // regra barraria 16 clientes reais no checkout (nomes curtos e incomuns
  // parecem "gibberish") e nenhum dos cadastros-bot, todos em domínio
  // descartável.
  //
  // Bloquear uma venda com "use um e-mail permanente" é pior que deixar um
  // lead sujo entrar. Um Gmail é entregável independente da cara do
  // local-part; sem domínio suspeito, o gibberish não sustenta bloqueio.
  if (PROVEDORES_CONHECIDOS.has(dominio)) {
    return { permitir: true, status: 'VALIDO', risco: 0, motivos: [], sugestao: null };
  }

  const prefixo = localPart.split(/[.+_-]/)[0];
  if (PREFIXOS_ROLE.has(prefixo)) { risco += 25; motivos.push('endereço institucional'); }

  const g = pontuarGibberish(localPart);
  if (g.score > 0) { risco += g.score; motivos.push(`local-part automatizado: ${g.motivo}`); }

  // Domínio fora dos provedores conhecidos + local-part com assinatura de
  // gerador = descartável, mesmo que o DNS não responda. Sem esta regra o
  // validador falha em aberto justamente quando o DoH cai.
  if (g.score >= 45) {
    return {
      permitir: false, status: 'INVALIDO', risco: 100,
      motivos: [...motivos, 'padrão de e-mail temporário'], sugestao: null,
      mensagem: 'Use um e-mail permanente para receber seu pedido.',
    };
  }

  const d = await analisarDominioDoh(dominio, env);
  if (d.erro) motivos.push(`DNS inconclusivo (${d.erro})`);
  if (!d.temMx && !d.erro) {
    return {
      permitir: false, status: 'INVALIDO', risco: 100,
      motivos: ['domínio não recebe e-mail'], sugestao: null,
      mensagem: 'Esse domínio de e-mail não existe. Confere o endereço?',
    };
  }
  if (d.mxDescartavel) { risco += 70; motivos.push('e-mail temporário'); }

  // Lista opcional de domínios bloqueados, mantida em KV (chave "blocklist").
  // Mesma protecao das outras listas: se estiver ilegivel, ignora em vez de
  // estourar. Vale conferir esta chave -- ela foi escrita pelo vigia-dominios,
  // que imprime o comando no mesmo formato que o PowerShell corrompeu.
  const extra = await lerLista('blocklist', env);
  if (extra && extra.includes(dominio)) { risco += 70; motivos.push('domínio na blocklist'); }

  risco = Math.min(100, risco);
  const status = risco >= 70 ? 'INVALIDO' : risco >= 30 ? 'SUSPEITO' : 'VALIDO';

  return {
    permitir: risco < 70,
    status, risco, motivos, sugestao: null,
    mensagem: risco >= 70 ? 'Use um e-mail permanente para receber seu pedido.' : null,
  };
}

// --- tentativas de cartao --------------------------------------------------
// A unica regra desta operacao que age ANTES da transacao sair. As outras
// listas bloqueiam quem ja atacou; esta bloqueia o ato.
//
// COMO FUNCIONA
// O checkout avisa a cada tentativa de pagamento, mandando so o BIN (6
// primeiros digitos) e os 4 ultimos. Guardamos quais cartoes aquele e-mail ja
// tentou na janela e recusamos quando chega um cartao NOVO estando o limite
// ja atingido. Com LIMITE = 3, o terceiro cartao diferente nao sai.
//
// POR QUE 3 E NAO 2
// Medido nos pedidos reais de jul-ago/2026: com 3+ cartoes, 1 e-mail cai na
// regra e nenhum deles e cliente. Com 2+, caem 11 -- e um deles e cliente de
// verdade (primeiro cartao recusado, segundo aprovado, pedido de R$499
// faturado). Um falso positivo em onze e caro demais para regra automatica:
// cliente barrado nao reclama, some.
//
// O NUMERO DO CARTAO NUNCA CHEGA AQUI. Só BIN e os 4 finais, que é o
// suficiente para distinguir um cartão de outro.
const CARTAO_LIMITE = 3;
const CARTAO_JANELA = 60 * 60 * 2;  // 2 horas

// Teto de tentativas de pagamento por IP por hora.
//
// O IP vem do cabecalho CF-Connecting-IP, posto pela Cloudflare: ao contrario
// de e-mail, CPF e nome, o cliente nao consegue forjar.
//
// 10 e folgado de proposito. Familia dividindo a mesma casa, escritorio com
// varios compradores e operadora que usa CGNAT (varios clientes atras de um
// IP so) sao normais no Brasil. Um teto apertado aqui derruba cliente real
// sem aviso -- e ninguem reclama de checkout que nao deixou comprar.
const IP_LIMITE = 10;
const IP_JANELA = 60 * 60;  // 1 hora

// Conta a tentativa no teto por IP e diz se estourou.
//
// FICA SEPARADO DE PROPOSITO. Ate 02/09/2026 esta contagem morava no meio da
// regra de cartoes distintos, DEPOIS do "return" que desiste quando o numero
// do cartao nao pode ser lido. Como no checkout da VTEX o campo do cartao vive
// dentro de um iframe, aquele return acontecia SEMPRE -- e o teto por IP,
// que nao precisa saber qual e o cartao, nunca rodava. A rota inteira ficou
// nove dias sem receber uma unica chamada.
//
// Agora o teto e independente: vale mesmo sem cartao identificado, que e o
// unico caso que realmente acontece em producao.
async function contarIp(corpo, env, soConsulta) {
  const ip = corpo.__ip || '';
  if (!ip) return { estourou: false, n: 0 };
  const hora = new Date().toISOString().slice(0, 13);  // AAAA-MM-DDTHH
  const chaveIp = `ip:${hora}:${await sha256Hex(ip)}`;
  const n = parseInt(await env.CACHE.get(chaveIp) || '0', 10) + 1;
  if (!soConsulta) {
    await env.CACHE.put(chaveIp, String(n), { expirationTtl: IP_JANELA * 2 });
  }
  return { estourou: n > IP_LIMITE, n };
}

// Resposta do teto por IP, no modo configurado.
function respostaIp(ipN, modo, distintos) {
  return {
    permitir: modo !== 'bloquear',
    status: modo === 'bloquear' ? 'BLOQUEADO' : 'OBSERVADO',
    cartoes: distintos,
    motivos: [`${ipN} tentativas de pagamento do mesmo IP em 1h`],
    mensagem: modo === 'bloquear'
      ? 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.'
      : null,
  };
}

async function tentativaCartao(corpo, env) {
  const email = String(corpo.email || '').trim().toLowerCase();
  if (!email) return { permitir: true, status: 'IGNORADO', motivos: ['sem e-mail'] };

  // "consultar" pergunta o veredito SEM contar. O checkout usa isto quando o
  // campo do cartao e preenchido: se ja da para saber que este seria o
  // terceiro, avisamos antes de a pessoa apertar o botao. Sem esse modo,
  // digitar e corrigir o numero contaria como varias tentativas.
  const soConsulta = corpo.consultar === true;
  const modo = env.CARTAO_MODO || 'observar';

  // Cartao ilegivel (campo em iframe, por exemplo) nao entra na regra de
  // cartoes DISTINTOS: sem saber qual cartao e, nao da para dizer se e um
  // novo, e chutar aqui barraria quem so repetiu o mesmo cartao recusado.
  //
  // Mas a tentativa em si e real e conta para o teto por IP -- este e o
  // caminho por onde passa quase todo o trafego de verdade.
  const bin = String(corpo.bin || '').replace(/\D/g, '').slice(0, 6);
  const fim = String(corpo.finais || '').replace(/\D/g, '').slice(-4);
  if (!bin || !fim) {
    const soIp = await contarIp(corpo, env, soConsulta);
    if (soIp.estourou) return respostaIp(soIp.n, modo, 0);
    return {
      permitir: true, status: 'IGNORADO', ip: soIp.n,
      motivos: ['cartao nao identificado'],
    };
  }
  const cartao = `${bin}-${fim}`;

  const chave = `cart:${await sha256Hex(email)}`;
  let reg = { c: [], em: Date.now() };
  try {
    const bruto = await env.CACHE.get(chave);
    if (bruto) {
      const j = JSON.parse(bruto);
      if (j && Array.isArray(j.c)) reg = j;
    }
  } catch { /* registro ilegivel: recomeca em vez de estourar */ }

  const jaVisto = reg.c.includes(cartao);
  const distintos = reg.c.length + (jaVisto ? 0 : 1);

  // Repetir O MESMO cartao nunca bloqueia. Cliente com cartao recusado tenta
  // de novo o mesmo -- e o comportamento normal, e a regra tem que deixar.
  const estourou = !jaVisto && distintos >= CARTAO_LIMITE;

  if (!jaVisto && !soConsulta) {
    reg.c.push(cartao);
    // Cap defensivo: sem isto um ataque longo faz o registro crescer sem fim.
    if (reg.c.length > 20) reg.c = reg.c.slice(-20);
    await env.CACHE.put(chave, JSON.stringify(reg), { expirationTtl: CARTAO_JANELA });
  }

  // --- teto por IP ---------------------------------------------------------
  const porIp = await contarIp(corpo, env, soConsulta);
  if (porIp.estourou) return respostaIp(porIp.n, modo, distintos);

  if (!estourou) {
    return { permitir: true, status: 'VALIDO', cartoes: distintos, motivos: [] };
  }

  return {
    // Em "observar" conta e devolve o motivo, mas a venda segue. Serve para
    // voce ver o numero real antes de deixar a regra travar de verdade.
    permitir: modo !== 'bloquear',
    status: modo === 'bloquear' ? 'BLOQUEADO' : 'OBSERVADO',
    cartoes: distintos,
    motivos: [`${distintos}o cartao distinto em 2h`],
    mensagem: modo === 'bloquear'
      ? 'Muitas tentativas com cartoes diferentes. Aguarde e tente novamente, ou fale com o nosso atendimento.'
      : null,
  };
}

// --- contadores ------------------------------------------------------------
//
// COTA DE ESCRITA. O plano gratuito da Cloudflare da 1.000 escritas na KV por
// dia. A versao antiga gravava UMA POR REQUISICAO -- so os contadores comiam a
// cota inteira num dia de movimento, e foi o que aconteceu em 31/08/2026.
// Estourar nao derruba a loja (o Worker falha em aberto), mas o limite de
// cartoes para de bloquear e a blocklist nao consegue ser publicada ate a
// meia-noite UTC. Ou seja: contador de enfeite desligava a defesa de verdade.
//
// Duas mudancas resolvem:
//
//   1. UMA CHAVE POR DIA. Antes era cnt:<dia>:<status> -- uma chave, e uma
//      escrita, por status. Agora e cnt:<dia>, um objeto {VALIDO: 12, ...}.
//      Custa uma escrita so, nao importa quantos status apareceram no dia.
//   2. ACUMULA NA MEMORIA. A contagem fica no isolate e so desce para a KV a
//      cada 5 minutos. Teto de 288 escritas por dia para todos os contadores
//      somados, contra as 1.000 do plano -- sobra folga para o que importa
//      (cart:, ip:, blocklist), que nunca pode ser barrado por estatistica.
//
// O preco, dito na cara: se o isolate morrer antes de esvaziar, some ate 5
// minutos de contagem, e dois isolates gravando juntos podem se sobrescrever.
// /stats e diagnostico, nao contabilidade -- serve para decidir se uma regra
// pode passar de "observar" para "bloquear", e para isso a ordem de grandeza
// basta. NENHUMA decisao de bloqueio le estes numeros.
const CNT_TTL = 60 * 60 * 24 * 45;
const CNT_INTERVALO = 5 * 60 * 1000;   // 5 minutos entre descargas

const cntBuffer = new Map();   // "cnt:<dia>" -> { VALIDO: 3, ... }
let cntUltimaDescarga = 0;

// Sincrona de proposito: contar nunca deve segurar a resposta do checkout.
function contar(env, status) {
  const chave = `cnt:${new Date().toISOString().slice(0, 10)}`;
  const dia = cntBuffer.get(chave) || {};
  dia[status] = (dia[status] || 0) + 1;
  cntBuffer.set(chave, dia);
}

async function descarregarContadores(env, forcar = false) {
  if (!cntBuffer.size) return;
  const agora = Date.now();
  if (!forcar && agora - cntUltimaDescarga < CNT_INTERVALO) return;
  cntUltimaDescarga = agora;

  // Tira do buffer ANTES de gravar: se a gravacao falhar, o que se perde e a
  // contagem de uma janela, e nao a de todas as janelas seguintes acumuladas.
  const pendentes = [...cntBuffer];
  cntBuffer.clear();

  for (const [chave, novos] of pendentes) {
    try {
      let atual = {};
      const bruto = await env.CACHE.get(chave);
      if (bruto) {
        const j = JSON.parse(bruto);
        if (j && typeof j === 'object') atual = j;
      }
      for (const [s, n] of Object.entries(novos)) atual[s] = (atual[s] || 0) + n;
      await env.CACHE.put(chave, JSON.stringify(atual), { expirationTtl: CNT_TTL });
    } catch (e) {
      console.log(`[validador] contador ${chave} nao desceu: ${e.message}`);
    }
  }
}

// Todos os status que o Worker sabe produzir. Fica em um lugar so para /stats
// e o historico nao sairem de sincronia quando um status novo aparecer.
const STATUS_CONHECIDOS = [
  'VALIDO', 'SUSPEITO', 'INVALIDO', 'TYPO', 'BLOQUEADO', 'ERRO',
  'REDE_HOSPEDAGEM', 'CARTAO_OK', 'CARTAO_OBSERVADO', 'CARTAO_BLOQUEADO',
  // Tentativa de pagamento real em que o numero do cartao nao pode ser lido
  // (campo dentro do iframe da VTEX). E o caso NORMAL em producao, nao um
  // erro: conta para o teto por IP e nao para a regra de cartoes distintos.
  // Precisa estar aqui, senao some do resumo do /stats e da a impressao
  // errada de que a rota continua sem receber chamada nenhuma.
  'CARTAO_IGNORADO',
];

// Ate esta data o contador era gravado como cnt:<dia>:<status>, uma chave por
// status. Dia anterior ao corte ainda mora naquele formato, e 01/09/2026
// comecou num e terminou no outro -- por isso os dois sao SOMADOS, nao um
// usado no lugar do outro. A partir do corte a chave velha nao existe mais e
// nem vale a pena procurar.
const CNT_CORTE = '2026-09-02';

// Le o total de um dia somando o que ja esta na KV com o que ainda nao desceu,
// senao /stats consultado logo depois de um bloqueio mostra zero e assusta.
//
// Ler formato antigo custa leitura, nao escrita: o plano gratuito da 100.000
// leituras por dia e o /stats e consultado a mao. A cota que aperta e a de
// escrita, e essa funcao nao grava nada.
async function lerContadores(env, dia) {
  const chave = `cnt:${dia}`;
  const out = {};

  if (dia < CNT_CORTE) {
    for (const s of STATUS_CONHECIDOS) {
      const v = parseInt(await env.CACHE.get(`cnt:${dia}:${s}`) || '0', 10);
      if (v) out[s] = v;
    }
  }

  try {
    const bruto = await env.CACHE.get(chave);
    if (bruto) {
      const j = JSON.parse(bruto);
      if (j && typeof j === 'object') {
        for (const [s, n] of Object.entries(j)) out[s] = (out[s] || 0) + n;
      }
    }
  } catch { /* chave torta nao pode derrubar o /stats */ }

  const naMemoria = cntBuffer.get(chave);
  if (naMemoria) for (const [s, n] of Object.entries(naMemoria)) out[s] = (out[s] || 0) + n;
  return out;
}

// --- rede de origem --------------------------------------------------------
// ASN e o provedor de rede de quem chamou. Quem informa e a Cloudflare, nao o
// navegador: diferente de e-mail, CPF e user-agent, o cliente NAO consegue
// forjar este campo. Por isso e o sinal mais duro que temos.
//
// A ideia: cliente vem de operadora residencial ou de celular. Chamada de
// checkout saindo de datacenter e automacao. Um ataque real de card testing
// veio de ColoCrossing (AS36352) -- hospedagem, nao gente.
//
// COMECA EM MODO "observar" DE PROPOSITO. VPN corporativa, alguns provedores
// de internet e ate operadora movel as vezes aparecem em faixa de hospedagem.
// Bloquear no primeiro dia derruba cliente real e voce nao fica sabendo --
// venda perdida nao reclama. Deixe rodando alguns dias, veja em /stats quantos
// caem na regra e quais provedores aparecem, e so entao vire ASN_MODO para
// "bloquear" no wrangler.jsonc.
const ASN_HOSPEDAGEM = new Set([
  16509, 14618,    // Amazon AWS
  15169, 396982,   // Google Cloud
  8075,            // Microsoft Azure
  14061,           // DigitalOcean
  16276,           // OVH
  24940,           // Hetzner
  63949,           // Linode / Akamai
  36352,           // ColoCrossing  <- origem de um ataque real de card testing
  20473,           // Vultr / Choopa
  51167,           // Contabo
  197540,          // netcup
  9009,            // M247
  60068,           // Datacamp / CDN77
  212238,          // Datacamp
  62240,           // Clouvider
]);

// Rede nova aparece toda semana; lista fixa envelhece. O nome da organizacao
// pega o resto: quase todo provedor de hospedagem se identifica assim.
const PALAVRAS_HOSPEDAGEM =
  /(hosting|hostng|\bhost\b|cloud|data ?cent|\bcolo|\bvps\b|server|dedicated|proxy|\bvpn\b|datacamp)/i;

// Redes que PARECEM hospedagem pelo nome mas carregam gente de verdade:
// Cloudflare WARP e o iCloud Private Relay da Apple (que sai por Cloudflare,
// Akamai e Fastly). "cloud" no nome da Cloudflare casaria com a regra acima e
// barraria cliente de iPhone com Private Relay ligado.
const ASN_NUNCA_HOSPEDAGEM = new Set([
  13335,           // Cloudflare (WARP, iCloud Private Relay)
  36183, 20940,    // Akamai (iCloud Private Relay)
  54113,           // Fastly (iCloud Private Relay)
  714, 6185,       // Apple
]);

function ehHospedagem(asn, org) {
  const n = Number(asn);
  if (!(n > 0) || ASN_NUNCA_HOSPEDAGEM.has(n)) return false;
  return ASN_HOSPEDAGEM.has(n) || PALAVRAS_HOSPEDAGEM.test(String(org || ''));
}

function analisarRede(req) {
  const cf = req.cf || {};
  const asn = Number(cf.asn) || 0;
  const org = String(cf.asOrganization || '');
  return { asn, org, hospedagem: ehHospedagem(asn, org) };
}

// Catalogo do que apareceu, para voce decidir com dado e nao com palpite.
// asn:<numero> guarda o nome do provedor; cnt:<dia>:REDE_HOSPEDAGEM conta
// quantas chamadas bateram na regra naquele dia.
//
// CUIDADO COM A COTA. O plano gratuito da Cloudflare permite 1.000 ESCRITAS
// na KV por dia. Estourar nao derruba a loja -- o Worker falha em aberto --
// mas o limite de cartoes para de bloquear e a blocklist nao consegue ser
// publicada ate a meia-noite UTC. Aconteceu em 31/08/2026.
//
// Por isso esta funcao grava no MAXIMO uma vez por ASN por dia, em vez de a
// cada requisicao. O que interessa aqui e QUAIS provedores apareceram, nao
// quantas vezes -- a contagem por dia ja vem do cnt:<dia>:REDE_HOSPEDAGEM.
async function registrarRede(env, rede) {
  if (!rede.asn) return;
  const chave = `asn:${rede.asn}`;
  let reg = { org: rede.org || '(sem nome)', n: 0, ultimo: '' };
  try {
    const bruto = await env.CACHE.get(chave);
    if (bruto) {
      const j = JSON.parse(bruto);
      // Formato antigo guardava so o nome como texto puro.
      if (j && typeof j === 'object') reg = { ...reg, ...j };
    }
  } catch { /* texto puro do formato antigo: recomeca a contagem */ }
  const hoje = new Date().toISOString().slice(0, 10);
  if (reg.ultimo !== hoje) {
    reg.org = rede.org || reg.org;
    reg.n = (reg.n || 0) + 1;   // dias em que este provedor apareceu
    reg.ultimo = hoje;
    await env.CACHE.put(chave, JSON.stringify(reg), { expirationTtl: 60 * 60 * 24 * 90 });
  }
  if (rede.hospedagem) contar(env, 'REDE_HOSPEDAGEM');
}

// --- handler ---------------------------------------------------------------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origem = req.headers.get('Origin') || '';
    const permitidas = (env.ORIGENS_PERMITIDAS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': permitidas.includes(origem) ? origem : permitidas[0] || '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    };

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (url.pathname === '/stats') {
      // Protecao opcional: com o secret STATS_TOKEN configurado, so quem manda
      // "Authorization: Bearer <token>" le os numeros.
      if (env.STATS_TOKEN) {
        const auth = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        if (auth !== env.STATS_TOKEN) return new Response('not found', { status: 404, headers: cors });
      }
      const dia = new Date().toISOString().slice(0, 10);

      // ?dias=N devolve o historico. Com um dia so nao da para decidir se uma
      // regra pode passar de "observar" para "bloquear": e preciso ver se o
      // numero se repete ou foi um episodio isolado.
      const nDias = Math.min(30, Math.max(1, parseInt(url.searchParams.get('dias') || '1', 10)));

      // Consultar o /stats esvazia o buffer na hora: o numero que voce le e o
      // de agora, e nao o da ultima descarga de 5 minutos atras.
      await descarregarContadores(env, true);

      const historico = [];
      for (let i = 0; i < nDias; i++) {
        const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        historico.push({ dia: d, ...(await lerContadores(env, d)) });
      }

      // Reaproveita a primeira linha do historico em vez de reler a KV: duas
      // leituras seguidas da MESMA chave podem devolver valores diferentes (a
      // KV e eventualmente consistente e cada leitura pode cair num cache de
      // borda distinto), e o resumo do dia aparecia divergindo do historico.
      const out = {};
      for (const s of STATUS_CONHECIDOS) out[s] = historico[0][s] || 0;
      // Provedores de rede vistos ate agora, para decidir se ja da para
      // virar o ASN_MODO para "bloquear" sem derrubar cliente.
      const redes = [];
      const vistos = await env.CACHE.list({ prefix: 'asn:' });
      for (const k of vistos.keys) {
        const asn = k.name.slice(4);
        const bruto = await env.CACHE.get(k.name);
        let reg;
        try { reg = JSON.parse(bruto); } catch { reg = null; }
        if (!reg || typeof reg !== 'object') reg = { org: String(bruto || ''), n: 0, ultimo: '' };
        redes.push({
          asn: Number(asn),
          nome: reg.org,
          dias: reg.n || 0,
          ultimo: reg.ultimo || '',
          // Ja classificado aqui: quem le o /stats nao precisa conhecer a regra.
          datacenter: ehHospedagem(asn, reg.org),
        });
      }
      redes.sort((a, b) => b.dias - a.dias);   // era b.vezes, campo que nao existe: a lista saia sem ordem
      return Response.json(
        { dia, modo_asn: env.ASN_MODO || 'observar',
          modo_cartao: env.CARTAO_MODO || 'observar', ...out, redes, historico },
        { headers: cors },
      );
    }

    const rotaCpf = url.pathname === '/validar-cpf';
    const rotaCartao = url.pathname === '/tentativa-cartao';
    if ((url.pathname !== '/validar' && !rotaCpf && !rotaCartao) || req.method !== 'POST') {
      return new Response('not found', { status: 404, headers: cors });
    }

    let corpo;
    try { corpo = await req.json(); }
    catch { return Response.json({ erro: 'json inválido' }, { status: 400, headers: cors }); }

    try {
      // O IP nao vem do corpo: quem informa e a Cloudflare, para o navegador
      // nao poder mentir sobre a propria origem.
      if (rotaCartao) corpo.__ip = req.headers.get('CF-Connecting-IP') || '';

      const r = rotaCartao
        ? await tentativaCartao(corpo, env)
        : rotaCpf
          ? await validarCpf(corpo.cpf, env)
          : await validar(corpo.email, env);

      // A regra de rede nao se aplica a contagem de cartao: a decisao ali ja e
      // sobre o ato, e somar dois motivos so confundiria o diagnostico.
      if (rotaCartao) {
        contar(env, r.status === 'VALIDO' ? 'CARTAO_OK' : `CARTAO_${r.status}`);
        ctx.waitUntil(descarregarContadores(env));
        return Response.json(r, { headers: cors });
      }

      // Rede de origem. Em "observar" so anota o motivo e conta -- a venda
      // segue. Em "bloquear" derruba. A troca e no wrangler.jsonc, sem mexer
      // em codigo.
      const rede = analisarRede(req);
      ctx.waitUntil(registrarRede(env, rede));
      if (rede.hospedagem) {
        r.motivos = [...(r.motivos || []),
          `rede de hospedagem (AS${rede.asn} ${rede.org})`];
        if ((env.ASN_MODO || 'observar') === 'bloquear' && r.permitir) {
          r.permitir = false;
          r.status = 'BLOQUEADO';
          r.risco = 100;
          r.mensagem = 'Nao conseguimos concluir por aqui. Tente pelo aplicativo do seu celular.';
        }
      }

      contar(env, r.status);
      ctx.waitUntil(descarregarContadores(env));
      return Response.json(r, { headers: cors });
    } catch (e) {
      // Falha do validador NUNCA bloqueia venda — deixa passar e registra
      contar(env, 'ERRO');
      ctx.waitUntil(descarregarContadores(env));
      return Response.json(
        { permitir: true, status: 'ERRO', risco: 0, motivos: [String(e.message || e)], sugestao: null },
        { headers: cors },
      );
    }
  },
};
