/**
 * Quem montou carrinho, nao comprou, e MERECE um contato.
 *
 *     npm run recuperar                   # ultimos 7 dias
 *     node src/recuperacao/clientes-travados.mjs 30            # ultimos 30 dias
 *     node src/recuperacao/clientes-travados.mjs 1 --bloquear --so-bloqueio
 *                                         # modo "vigia de cartoes" (de hora em hora)
 *
 * Gera estes arquivos em `saida/clientes-travados/`:
 *   mensagens-para-enviar.txt <- o texto pronto de cada pessoa, para copiar
 *   clientes-para-ajudar.csv  <- gente de verdade, ordenada por valor do carrinho
 *   fraude-descartada.csv     <- o que foi cortado e por que (para conferir)
 *   para-olhar.csv            <- 2 cartoes distintos: voce decide caso a caso
 *
 *   sem-como-contatar.csv     <- e-mail morto e sem telefone (so se houver)
 *
 * O problema que ele resolve: a lista crua de "abandonou o carrinho" vem
 * dominada por card testing. Na loja onde isto nasceu, de 54 travados em 30
 * dias, 28 eram fraude. Mandar e-mail de recuperacao para a lista crua e queimar remetente
 * com bot. Aqui a fraude sai ANTES, cruzando tres fontes:
 *
 *   1. Master Data (CL)   -> quem digitou e-mail no checkout e em que etapa parou
 *   2. OMS                -> quem virou pedido (esses saem da lista)
 *   3. API de Pagamentos  -> quantos CARTOES DISTINTOS cada e-mail queimou
 *
 * O sinal que separa fraude de cliente e o item 3. Cliente real tem UM cartao
 * recusado; card testing tem treze. Nenhum outro campo distingue os dois: nome,
 * CPF e endereco vem preenchidos e plausiveis nos dois casos.
 *
 * ARMADILHAS DA API, ja pagas -- nao "consertar":
 *
 *  - `/api/pvt/transactions` ignora startTime, endTime e pageNumber. Os tres
 *    sao aceitos com 200 e nao filtram nada. O parametro de pagina que funciona
 *    e `page`. E pageSize maximo e 10; 25 ja devolve 400.
 *  - O e-mail no pedido do OMS vem mascarado como
 *    `nome@dominio.com-265302430128b.ct.vtex.com.br`. Sem desmascarar, ninguem
 *    cruza com o Master Data e todo comprador vira "travado".
 *  - O numero do cartao so aparece em /interactions, dentro do texto do callback
 *    do adquirente. Nao existe campo estruturado.
 *  - `code: "0000" / "Transacao aprovada com sucesso"` NAO quer dizer aprovada:
 *    a Pagar.me manda esse texto junto de `"status":"denied"`. Vale o status de
 *    dentro do callback, nao o codigo.
 *  - A busca `q=` do OMS nao indexa e-mail mascarado. Buscar por dominio ali
 *    devolve 0 sempre, inclusive para dominio com 510 pedidos.
 */
import { BASE, H, pastaDe, CONFIG, VALIDADOR_DIR, LOJA_NOME, ASSINATURA, cfg } from "../lib/env.mjs";
import { ehContaDaCasa } from "../lib/conta-da-casa.mjs";

const meuArquivo = (nome) => pastaDe("clientes-travados", nome);
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";


// Le liberados.json: quem voce ja analisou e concluiu que e cliente de verdade.
//
// Arquivo ausente ou torto NAO pode derrubar a rotina -- ela roda sozinha toda
// segunda e um JSON com virgula sobrando nao vale perder o relatorio da semana.
// Nesse caso segue sem liberacao nenhuma, que e o lado seguro: no maximo um
// caso ja resolvido reaparece para voce olhar de novo.
function lerLiberados() {
  const caminho = path.join(CONFIG, "liberados.json");
  try {
    const dados = JSON.parse(fs.readFileSync(caminho, "utf8"));
    const lista = Array.isArray(dados) ? dados : (dados.emails || []);
    return new Set(lista
      .map((x) => String(typeof x === "string" ? x : x.email || "").trim().toLowerCase())
      .filter(Boolean));
  } catch (e) {
    if (e.code !== "ENOENT") {
      console.log(`[liberados] liberados.json ilegivel (${e.message}) -- seguindo sem ele.`);
    }
    return new Set();
  }
}
// Le email-nao-existe.json: enderecos que voltaram como hard bounce.
//
// Mesmo cuidado do liberados.json: arquivo torto nao derruba a rotina. Sem ele
// o script so deixa de saber que aquele e-mail nao existe -- no maximo voce
// manda uma mensagem que volta, que e o lado seguro.
function lerNaoExiste() {
  const caminho = path.join(CONFIG, "email-nao-existe.json");
  try {
    const dados = JSON.parse(fs.readFileSync(caminho, "utf8"));
    const lista = Array.isArray(dados) ? dados : (dados.emails || []);
    return new Set(lista
      .map((x) => String(typeof x === "string" ? x : x.email || "").trim().toLowerCase())
      .filter(Boolean));
  } catch (e) {
    if (e.code !== "ENOENT") {
      console.log(`[bounce] email-nao-existe.json ilegivel (${e.message}) -- seguindo sem ele.`);
    }
    return new Set();
  }
}

const DIAS = Number(process.argv[2]) || 7;

// --bloquear    -> bloqueia sozinho quem tem 3+ cartoes distintos e publica
// --so-bloqueio -> nao reescreve os arquivos que voce abre (as listas de
//                  recuperacao sao SEMANAIS; o vigia roda de hora em hora com
//                  janela de 1 dia e sobrescreveria a lista boa por uma
//                  versao de um dia so).
const AUTO_BLOQUEAR = process.argv.includes("--bloquear");
const SO_BLOQUEIO = process.argv.includes("--so-bloqueio");

/** Dominios descartaveis vistos nos ataques. Espelha DOMINIOS_DESCARTAVEIS do
 *  validador; aqui so classifica o relatorio, nao bloqueia nada. */
const DESCARTAVEL = /@(minitts\.net|bocably\.com|prodbits\.com|kikaga\.com|koboywin\.com|ittiv\.com|novelv\.com|neplis\.com|playboot\.com|joystill\.com|hutdot\.com|luhupo\.com|aquas\.live|xelvo\.me|temzo\.tech|archifun\.com|uorak\.com|bevriz\.com|adosnan\.com|nestvia\.com|epaynine\.com|dysonc\.com|fisedo\.com|acoxs\.com|buloan\.com|duvips\.com|gosiper\.com|gufum\.com|bltiwd\.com|mailnull\.com|firemail\.com\.br|mailinator\.com|guerrillamail\.com|yopmail\.com|tempmail\.com|sharklasers\.com|trashmail\.com|getnada\.com|maildrop\.cc|moakt\.com)$/i;

/** Contas de teste da propria loja. Cancelado nelas significa que o modal abriu
 *  e ela fechou -- nunca contar como falha de checkout nem como cliente. */
// Quem ja esta na blocklist do validador. Sem isto, quem foi bloqueado semana
// passada reaparece toda semana nas listas e voce reanalisa o mesmo caso.
// A KV guarda so o hash do CPF, entao a comparacao e por hash -- o numero em
// claro vem do gateway e e hasheado aqui para conferir.

// --- auto-bloqueio ---------------------------------------------------------
// Roda so com --bloquear. E o unico caminho de defesa que NAO depende de o
// atacante ter executado nosso JavaScript: le a API de Pagamentos, ou seja, ve
// a tentativa mesmo quando ela veio direto da API da VTEX. Por isso vale rodar
// de hora em hora -- reduz a janela de exposicao de dias para uma hora.
//
// CRITERIO DELIBERADAMENTE ESTREITO: 3+ cartoes distintos no mesmo e-mail OU
// no mesmo CPF. Dominio descartavel, "CPF em varios e-mails" e e-mail sem
// sentido continuam decisao sua. Isto roda sozinho, sem ninguem olhando:
// bloquear cliente real aqui e prejuizo silencioso, entao so entra o sinal que
// nunca errou ate hoje.
//
// O criterio por CPF entrou em 04/09/2026. So por e-mail, o ataque de jul-ago
// passava inteiro: 31 tentativas com 27 cartoes espalhadas em 25 e-mails davam
// UM cartao por e-mail e nada disparava. Aferido sobre 90 dias de pedidos --
// por e-mail: zero casos com 3+; por CPF: um caso, com zero compras. Nenhum
// cliente real chegou a 3 cartoes em 24h por nenhum dos dois.
//
// "CPF em varios e-mails" segue FORA do automatico de proposito: pode ser
// familia compartilhando ou recadastro. E "3 cartoes no mesmo CPF" que e duro.
function autoBloquear(descartados) {
  const pasta = VALIDADOR_DIR;
  // Entra quem tem o sinal e ainda tem ALGUMA peca livre -- e-mail ou CPF.
  const alvos = descartados.filter((c) =>
    c.cartoesAlto && (!c.bloqEmail || (c.cpf && !c.bloqCpf)));

  if (!alvos.length) {
    console.log("\nauto-bloqueio: nada novo com 3+ cartoes distintos (e-mail ou CPF).");
    return;
  }

  const node = (args) =>
    execFileSync(process.execPath, args, { cwd: pasta, encoding: "utf8" });

  console.log(`\nauto-bloqueio: ${alvos.length} para bloquear`);
  for (const c of alvos) {
    const nota = `AUTOMATICO ${new Date().toISOString().slice(0, 16)} -- ` +
      `${Math.max(c.cartoes, c.cartoesNoCpf || 0)} cartoes distintos ` +
      `(${c.cartoes >= 3 ? "no e-mail" : "no CPF"}: ${c.listaCartoes}) entre ` +
      `${c.primeira} e ${c.ultima}, IP ${c.ips || "?"}`;
    try {
      if (!c.bloqEmail) {
        node(["bloquear.mjs", "email", c.email, nota]);
        console.log(`   bloqueado ${c.email}`);
      }
      if (c.cpf && !c.bloqCpf) {
        node(["bloquear.mjs", "cpf", c.cpf, `${c.email} -- ${nota}`]);
        console.log(`   bloqueado CPF final ${String(c.cpf).slice(-3)}`);
      }
    } catch (e) {
      // CPF invalido ou ja bloqueado sai com codigo 2: nao e falha do laco.
      console.log(`   ! ${c.email}: ${String(e.stdout || e.message).trim().split("\n")[0]}`);
    }
  }

  // Publicar e a parte que vale. Se isto falhar, a lista fica so no disco e
  // o bloqueio NAO esta valendo -- por isso o aviso e barulhento.
  try {
    for (const chave of ["blocklist-emails", "blocklist-cpfs"]) {
      execFileSync("npx", ["wrangler", "kv", "key", "put", "--binding=CACHE", chave,
        "--path", `${chave}.json`, "--remote"],
        { cwd: pasta, encoding: "utf8", shell: true });
    }
    console.log("   publicado na Cloudflare -- ja esta valendo no checkout.");
  } catch (e) {
    console.log("\n   !! PUBLICACAO FALHOU. Os bloqueios estao no disco mas NAO no ar.");
    console.log("      Rode na pasta workers/validador:");
    console.log("      npx wrangler kv key put --binding=CACHE blocklist-emails --path blocklist-emails.json --remote");
    console.log("      npx wrangler kv key put --binding=CACHE blocklist-cpfs --path blocklist-cpfs.json --remote");
  }
}


// --- coerencia do cadastro -------------------------------------------------
// Eixo diferente dos outros. Cartao, dominio e BIN sao sinais do atacante que
// JA conhecemos -- contra um ator novo, que usa gmail e cartao de BIN comum,
// eles simplesmente nao existem, e a ausencia deles vira "parece cliente".
//
// Estes sinais nao dependem de conhecer ninguem. Perguntam so: este cadastro
// faz sentido? Exemplo real (anonimizado): nome completo que nao tem nada a
// ver com o e-mail, telefone de DDD do Maranhao e entrega em Minas -- caso que
// todas as regras anteriores deixaram passar.
//
// NENHUM DELES CORTA SOZINHO. Medido sobre os pedidos de jul-ago/2026: dos 29
// pedidos com DDD divergente da UF, 8 foram FATURADOS -- gente que mudou de
// estado, presente enviado para outro endereco, celular antigo. 12% de falso
// positivo e inaceitavel para corte automatico. Servem para pontuar e mandar
// o caso para o para-olhar.csv, onde quem decide e voce.
const DDD_UF = {
  11:"SP",12:"SP",13:"SP",14:"SP",15:"SP",16:"SP",17:"SP",18:"SP",19:"SP",
  21:"RJ",22:"RJ",24:"RJ",27:"ES",28:"ES",
  31:"MG",32:"MG",33:"MG",34:"MG",35:"MG",37:"MG",38:"MG",
  41:"PR",42:"PR",43:"PR",44:"PR",45:"PR",46:"PR",
  47:"SC",48:"SC",49:"SC",51:"RS",53:"RS",54:"RS",55:"RS",
  61:"DF",62:"GO",64:"GO",63:"TO",65:"MT",66:"MT",67:"MS",
  68:"AC",69:"RO",71:"BA",73:"BA",74:"BA",75:"BA",77:"BA",79:"SE",
  81:"PE",87:"PE",82:"AL",83:"PB",84:"RN",85:"CE",88:"CE",86:"PI",89:"PI",
  91:"PA",93:"PA",94:"PA",92:"AM",97:"AM",95:"RR",96:"AP",98:"MA",99:"MA",
};

const semAcento = (t) => String(t || "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Particulas nao contam como pedaco do nome: "de barros" nao liga nada.
const PARTICULAS = new Set(["de","da","do","das","dos","e","di","du","van","von"]);

function sinaisCadastro(p, email, g) {
  const sinais = [];
  const nome = [p.firstName, p.lastName].filter(Boolean).join(" ") || (g && g.nome) || "";

  // a) o e-mail nao tem nada do nome (nem o nome nada do e-mail)
  const local = semAcento(email.split("@")[0]).replace(/[^a-z]/g, "");
  const partes = semAcento(nome).split(/\s+/)
    .filter((x) => x.length >= 3 && !PARTICULAS.has(x));
  if (nome && local.length >= 4 && partes.length &&
      !partes.some((x) => local.includes(x) || x.includes(local))) {
    sinais.push("e-mail nao tem relacao com o nome");
  }

  // b) DDD do telefone x estado do cadastro
  let tel = String(p.homePhone || (g && g.telefone) || "").replace(/\D/g, "");
  if (tel.startsWith("55")) tel = tel.slice(2);
  const ddd = tel.length >= 10 ? Number(tel.slice(0, 2)) : 0;
  const uf = String(p.state || (g && g.uf) || "").toUpperCase();
  if (ddd && DDD_UF[ddd] && uf && DDD_UF[ddd] !== uf) {
    sinais.push(`DDD ${ddd} (${DDD_UF[ddd]}) x entrega ${uf}`);
  }

  // c) o nome parece preenchido por maquina: espaco duplo (assinatura de
  //    colagem de base vazada, ex.: "Maria  Silva") ou so uma palavra
  if (/\s{2,}/.test(nome)) sinais.push("espaco duplo no nome");
  else if (nome && partes.length < 2) sinais.push("nome sem sobrenome");

  return sinais;
}

function jaBloqueados() {
  const arq = path.join(VALIDADOR_DIR, "bloqueios.json");
  try {
    const j = JSON.parse(fs.readFileSync(arq, "utf8"));
    return {
      emails: new Set((j.emails || []).map((e) =>
        String(typeof e === "string" ? e : e.v).toLowerCase())),
      cpfs: new Set((j.cpfs || []).map((c) => c.hash)),
    };
  } catch {
    // Sem o arquivo o script continua funcionando, so nao marca nada.
    return { emails: new Set(), cpfs: new Set() };
  }
}
const BLOQUEADOS = jaBloqueados();
const hashCpf = (cpf) =>
  createHash("sha256").update(String(cpf || "").replace(/\D/g, "")).digest("hex");

// A lista de enderecos da casa saiu daqui para conta-da-casa.json, para que
// mapa-mensal.py e diag-cartao.mjs usem exatamente a mesma regra. O padrao
// antigo era uma regex de e-mails exatos e deixava passar aliases como
// voce+cpf1@sualoja.com.br -- o +alias quebrava a correspondencia.

/** Dominio digitado errado: o e-mail nao existe, entao nao adianta escrever.
 *  Some sozinho conforme o validador do checkout for pegando na origem. */
const TYPO = /@(gmai\.com|gmial\.com|gmail\.con|hotmail\.con|hotmai\.com|hotmial\.com|outlok\.com|outllok\.com|yaho\.com|yahoo\.con)$/i;

/** Endereco sem intencao de compra: teclado batido, teste de formulario. */
const SEM_SENTIDO = /^(asda|asdf|wssad|wedsa|teste|test|qwer|aaa+)[0-9]*@|^[a-z]{1,4}[0-9]{3,}@(gmail|hotmail|outlook)\./i;

const iso = (d) => d.toISOString().slice(0, 10);
const HOJE = new Date();
const ATE = iso(new Date(HOJE.getTime() + 864e5));
const DE = iso(new Date(HOJE.getTime() - DIAS * 864e5));

const PAGAMENTOS = BASE.replace(".vtexcommercestable.com.br", ".vtexpayments.com.br");

async function pega(url, tentativas = 4) {
  for (let i = 0; i < tentativas; i++) {
    try {
      const r = await fetch(encodeURI(url), { headers: H });
      if (r.status === 429 || r.status >= 500) {
        await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
        continue;
      }
      if (!r.ok) return null;
      return await r.json();
    } catch {
      await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
    }
  }
  return null;
}

/** `nome@dominio.com-265302430128b.ct.vtex.com.br` -> `nome@dominio.com` */
function desmascara(email) {
  return String(email || "").toLowerCase()
    .replace(/-\d+b?\.ct\.vtex\.com\.br$/, "").trim();
}

/** Perfis do Master Data tocados na janela. Um perfil nasce quando alguem
 *  digita o e-mail na primeira tela do checkout, mesmo sem concluir nada. */
async function perfis() {
  const campos = "id,email,firstName,lastName,document,homePhone,createdIn," +
    "updatedIn,checkouttag,carttag,rclastcart,rclastcartvalue,rclastsessiondate," +
    "state,city";
  const vistos = new Map();
  for (let i = 0; i < 2000; i += 50) {
    const url = `${BASE}/api/dataentities/CL/search?_fields=${campos}` +
      `&_where=(updatedIn between ${DE} AND ${ATE})&_sort=updatedIn ASC`;
    const r = await fetch(encodeURI(url), {
      headers: { ...H, "REST-Range": `resources=${i}-${i + 49}` },
    });
    if (!r.ok) break;
    const total = Number((r.headers.get("rest-content-range") || "").split("/")[1] || 0);
    const lote = await r.json();
    for (const p of lote) vistos.set(p.id, p);
    if (!lote.length || vistos.size >= total) break;
  }
  return [...vistos.values()];
}

/** E-mails que viraram pedido na janela. Precisa abrir pedido a pedido: a
 *  listagem do OMS nao traz e-mail. */
async function compradores() {
  const ids = [];
  for (let pg = 1; pg <= 20; pg++) {
    const d = await pega(`${BASE}/api/oms/pvt/orders?f_creationDate=creationDate:` +
      `[${DE}T00:00:00.000Z TO ${ATE}T23:59:59.999Z]&per_page=100&page=${pg}`);
    const l = (d && d.list) || [];
    ids.push(...l.map((o) => o.orderId));
    if (l.length < 100) break;
  }
  const mapa = new Map();
  for (let i = 0; i < ids.length; i += 8) {
    const lote = await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      const p = await pega(`${BASE}/api/oms/pvt/orders/${id}`);
      if (!p) return null;
      return {
        email: desmascara(((p.clientProfileData || {}).email) || ""),
        autorizado: !!p.authorizedDate,
      };
    }));
    for (const r of lote.filter(Boolean)) {
      const a = mapa.get(r.email) || { n: 0, autorizado: false };
      a.n++;
      a.autorizado = a.autorizado || r.autorizado;
      mapa.set(r.email, a);
    }
  }
  return mapa;
}

async function detalha(t) {
  const id = t.transactionId;
  const [det, pgs, inter] = await Promise.all([
    pega(`${PAGAMENTOS}/api/pvt/transactions/${id}`),
    pega(`${PAGAMENTOS}/api/pvt/transactions/${id}/payments`),
    pega(`${PAGAMENTOS}/api/pvt/transactions/${id}/interactions`),
  ]);
  if (!det) return null;
  const campo = (n) => ((det.fields || []).find((f) => f.name === n) || {}).value;
  let perfil = {}, entrega = {};
  try {
    perfil = JSON.parse(campo("clientProfileData") || "{}");
  } catch {
    perfil = {};
  }
  // O cadastro do Master Data costuma vir sem nome e sem telefone para quem
  // nao concluiu compra -- mas a transacao no gateway tem tudo. Sem isto, os
  // casos de cadastro incoerente passavam despercebidos.
  try {
    entrega = JSON.parse(campo("shippingData") || "{}");
  } catch {
    entrega = {};
  }

  // Cartoes e status real so existem no texto do callback do adquirente.
  const cartoes = new Set();
  let statusReal = null;
  for (const i of Array.isArray(inter) ? inter : []) {
    const m = String(i.Message || "");
    const c = m.match(/"firstDigits":"(\d+)"[^}]*?"lastDigits":"(\d+)"/);
    if (c) cartoes.add(`${c[1]}...${c[2]}`);
    const s = m.match(/"status":"(\w+)"/);
    if (s && !statusReal) statusReal = s[1];
  }
  const p = (Array.isArray(pgs) ? pgs : [])[0] || {};
  const cr = p.connectorResponse || p.ConnectorResponses || {};
  return {
    email: (perfil.email || "").toLowerCase(),
    quando: t.startDate,
    valor: (t.value || 0) / 100,
    aprovada: statusReal === "approved",
    meio: p.paymentSystemName || "",
    motivo: p.returnMessage || cr.Message || cr.message || "",
    ip: campo("ip") || "",
    cartoes: [...cartoes],
    documento: perfil.document || "",
    nome: [perfil.firstName, perfil.lastName].filter(Boolean).join(" "),
    telefone: perfil.phone || "",
    uf: (entrega.address || {}).state || "",
  };
}

/** Transacoes do gateway na janela, com motivo da recusa e cartoes usados. */
async function transacoes() {
  const corte = `${DE}T00:00:00`;
  const lista = [];
  for (let pg = 1; pg <= 400; pg++) {
    const d = await pega(`${PAGAMENTOS}/api/pvt/transactions?pageSize=10&page=${pg}`);
    const itens = (d && d.items) || [];
    if (!itens.length) break;
    let acabou = false;
    for (const t of itens) {
      if ((t.startDate || "") >= corte) lista.push(t);
      else acabou = true;
    }
    if (acabou) break;
  }
  const unicas = [...new Map(lista.map((t) => [t.transactionId, t])).values()];
  const saida = [];
  for (let i = 0; i < unicas.length; i += 8) {
    const lote = await Promise.all(unicas.slice(i, i + 8).map(detalha));
    saida.push(...lote.filter(Boolean));
  }
  return saida;
}

/** Historico de quem ja comprou, montado de rodada em rodada.
 *
 *  Muda a conversa: "voce esqueceu o carrinho" para quem nunca comprou, e
 *  "vi que voce voltou" para quem ja e cliente. Nao da para tirar isso do
 *  Master Data -- `productPurchasedTag` preenche em uns e nao em outros
 *  (cliente que comprou em 04/08/2026 ficou com a tag vazia mesmo assim).
 *
 *  NAO varre historico antigo de proposito. A cada rodada guarda so quem
 *  comprou na janela daquela semana, aproveitando os pedidos que o script ja
 *  buscou. Entao a coluna comeca vazia e vai enchendo: depois de dois meses
 *  rodando toda semana, reconhece quem comprou nesses dois meses. Quem comprou
 *  antes de o script existir aparece como "nao" -- e falso negativo conhecido,
 *  nunca falso positivo.
 */
function leHistorico() {
  try {
    return JSON.parse(fs.readFileSync(meuArquivo("_compradores.json"), "utf8"));
  } catch {
    return { emails: {} };
  }
}

/** Junta os compradores desta janela ao historico e grava. Chamar DEPOIS de
 *  classificar, senao quem comprou nesta semana ja entra como "ja era cliente". */
function gravaHistorico(cache, comprou) {
  for (const [email, dados] of comprou) {
    if (!email || !dados.autorizado) continue;
    const a = cache.emails[email] || { n: 0, ultima: "" };
    a.n += dados.n;
    a.ultima = iso(HOJE);
    cache.emails[email] = a;
  }
  fs.writeFileSync(meuArquivo("_compradores.json"), JSON.stringify(cache), "utf8");
}

/* ------------------------------------------------------------------
 *  HISTORICO DE APARICOES NA LISTA DE RECUPERACAO
 *
 *  Guarda toda vez que uma pessoa entrou em clientes-para-ajudar. Nao serve
 *  para tirar ninguem da lista: serve para voce ver, ao lado do nome, que
 *  aquela pessoa ja esteve ali antes -- quando, com carrinho de quanto e
 *  parando em que etapa -- e decidir se manda outra mensagem, se muda o texto
 *  ou se e caso de ligar.
 *
 *  A regra e de proposito NAO suprimir: quem entra na lista toda semana e nunca
 *  fecha e justamente o caso que merece MAIS atencao, nao menos. Sumir com essa
 *  pessoa da lista esconderia o padrao mais util que o relatorio tem.
 *
 *  Como o _compradores.json, comeca vazio e vai enchendo: na primeira rodada
 *  depois desta mudanca todo mundo aparece como 1a vez, mesmo quem ja recebeu
 *  mensagem antes. Falso negativo conhecido, some depois de algumas semanas.
 * ------------------------------------------------------------------ */
const APARICOES_GUARDADAS = 12;   // por pessoa; ~3 meses de rodada semanal

function leAparicoes() {
  try {
    const j = JSON.parse(fs.readFileSync(meuArquivo("_aparicoes.json"), "utf8"));
    return j && j.emails ? j : { emails: {} };
  } catch {
    return { emails: {} };
  }
}

/** Registra quem entrou na lista HOJE. Chamar so depois de gravar os arquivos:
 *  se a rodada morrer no meio, e melhor nao ter registrado do que registrar uma
 *  aparicao que voce nunca chegou a ver. */
function gravaAparicoes(hist, lista) {
  const hoje = iso(HOJE);
  for (const c of lista) {
    // Filtra a data de hoje antes de acrescentar: rodar o script duas vezes no
    // mesmo dia nao pode virar "2a vez na lista".
    const antes = (hist.emails[c.email] || []).filter((a) => a.data !== hoje);
    antes.push({
      data: hoje,
      valor: Number(c.valor.toFixed(2)),
      etapa: c.etapa,
      tentativas: c.tentativas,
      produto: c.produto || "",
    });
    hist.emails[c.email] = antes.slice(-APARICOES_GUARDADAS);
  }
  try {
    fs.writeFileSync(meuArquivo("_aparicoes.json"),
      JSON.stringify(hist), "utf8");
  } catch (e) {
    // Perder o historico nao pode derrubar a rodada: as mensagens ja estao
    // gravadas e sao o que importa.
    console.log(`   (nao consegui gravar o historico de aparicoes: ${e.code || e.message})`);
  }
}

/** "2026-09-01 R$404,92 (FormaPagamento)" separado por " | ", da mais recente
 *  para a mais antiga. */
function resumoAparicoes(antes) {
  return antes.slice().reverse()
    .map((a) => `${a.data} R$${a.valor.toFixed(2)} (${a.etapa || "?"})`)
    .join(" | ");
}

/** Quando vale a pena parar de mandar texto e pegar o telefone.
 *
 *  Duas situacoes: quem ja apareceu 3+ vezes (as mensagens claramente nao
 *  estao funcionando com essa pessoa) ou quem esta na 2a vez com carrinho
 *  grande -- ai o valor paga o tempo da ligacao. Numeros escolhidos para
 *  caber na rotina semanal; mexa em VALOR_LIGAR se estiver ligando demais
 *  ou de menos. */
const VALOR_LIGAR = 250;
const casoDeLigar = (c) =>
  c.vezes >= 3 || (c.vezes >= 2 && c.valor >= VALOR_LIGAR);


/* ------------------------------------------------------------------
 *  QUE TIPO DE TRAVA FOI -- NAO E TUDO "CARTAO RECUSADO"
 *
 *  Ate 08/09/2026 bastava ter transacao no gateway para a pessoa ser tratada
 *  como cartao recusado, e o e-mail dizia "o banco nao aprovou". Errado para
 *  quem nem usou cartao: um cliente escolheu Pagaleve, foi mandado para o
 *  site da Pagaleve e nao concluiu por la -- nenhum banco recusou nada.
 *
 *  Levantamento de 800 transacoes desde 01/06/2026, que e de onde saem estas
 *  listas: 714 cartao (Mastercard, Visa, Elo, Amex, Vale), 52 Pix, 21 Pagaleve
 *  e 6 PicPay. Ou seja, ~10% nao era cartao e recebia o texto errado.
 *
 *  Os quatro casos pedem conversas diferentes:
 *    cartao-recusado    o banco negou           -> oferecer Pix ou outro cartao
 *    app-nao-concluiu   Pagaleve/PicPay, saiu   -> reenviar link ou trocar meio
 *    pix-nao-pago       Pix gerado, nao pago    -> gerar outro
 *    erro-tecnico       quebrou do nosso lado   -> pedir desculpa, nao culpar
 * ------------------------------------------------------------------ */
const MEIOS_CARTAO = /^(mastercard|visa|elo|american express|vale|hipercard|diners|discover|aura|credz|sorocred|cabal|banese)/i;
// Pagam por fora, num site do parceiro. "Checkout canceled" aqui quer dizer
// que a pessoa nao terminou LA -- pode ter desistido ou pode ter sido
// reprovada na analise da Pagaleve. Nao da para saber pelo lado da VTEX, entao
// o texto nao pode afirmar nem uma coisa nem outra.
const MEIOS_APP = /pagaleve|picpay|mercado ?pago|ame/i;
const MEIO_PIX = /^pix/i;
// "Internal server error" e "BadGateway" nao sao recusa de ninguem: quebrou no
// meio do caminho. Culpar o cartao da pessoa nesse caso e feio.
const ERRO_TECNICO = /internal server error|bad ?gateway|gateway time|timeout|service unavailable/i;

function tipoDeTrava(c) {
  if (!c.tentativas) return "abandonou";
  if (ERRO_TECNICO.test(c.motivo || "")) return "erro-tecnico";
  // MEIOS_APP antes de MEIO_PIX de proposito: "Pagaleve Pix Mensal" tem "Pix"
  // no nome e cairia no ramo errado.
  if (MEIOS_APP.test(c.meio || "")) return "app-nao-concluiu";
  if (MEIO_PIX.test(c.meio || "")) return "pix-nao-pago";
  if (MEIOS_CARTAO.test(c.meio || "")) return "cartao-recusado";
  // Meio novo que a loja passou a aceitar: texto neutro, nunca "cartao".
  return "tentou-nao-fechou";
}

/** "Pagaleve" a partir de "Pagaleve Pix Mensal Transparente". */
const marcaDoMeio = (meio) => String(meio || "").split(" ")[0] || "o parceiro";

const ABORDAGEM = {
  "cartao-recusado": "cartao recusado -- oferecer outro meio",
  "app-nao-concluiu": "nao concluiu o pagamento no parceiro -- reenviar link",
  "pix-nao-pago": "Pix gerado e nao pago -- gerar outro",
  "erro-tecnico": "erro tecnico no pagamento -- nao foi culpa do cliente",
  "tentou-nao-fechou": "tentou pagar e nao fechou -- perguntar o que travou",
  "abandonou": "abandonou -- lembrar do carrinho",
};

async function nomeDoProduto(sku, cache) {
  if (!sku) return "";
  if (cache.has(sku)) return cache.get(sku);
  const d = await pega(`${BASE}/api/catalog_system/pvt/sku/stockkeepingunitbyid/${sku}`);
  const nome = (d && d.ProductName) || "";
  cache.set(sku, nome);
  return nome;
}

/** Escreve as mensagens ja prontas, uma por pessoa, para copiar e colar.
 *
 *  Existe porque cruzar planilha com modelo de texto a mao toda semana e chato
 *  e da erro. Aqui sai o texto certo para a situacao de cada um, com nome e
 *  produto ja preenchidos. Os modelos vivem em docs/emails-recuperacao.md; se mudar
 *  la, mudar aqui tambem.
 *
 *  Cuidado ao mexer no texto: ele vai para CLIENTE. Acento e obrigatorio, e
 *  nunca ponha artigo antes de `produto` -- o nome vem do catalogo e tanto faz
 *  se e "Camiseta" ou "Vestido", entao "o {produto}" erra o genero na metade
 *  dos casos.
 */
function mensagens(lista) {
  const L = [];
  L.push(`MENSAGENS PARA ENVIAR — gerado em ${iso(HOJE)}`);
  L.push("");
  L.push("Manda uma por uma, do seu e-mail normal (ou WhatsApp, quando tiver");
  L.push("número). Não usa remetente de campanha: o objetivo é a pessoa");
  L.push("RESPONDER contando o que travou.");
  L.push("");

  lista.forEach((c, i) => {
    const nome = (c.nome || "").trim().split(" ")[0];
    const produto = c.produto || "o item que você separou";
    const marca = marcaDoMeio(c.meio);
    const caso = c.tipo === "cartao-recusado" ? "CARTÃO RECUSADO"
      : c.tipo === "app-nao-concluiu" ? `NÃO CONCLUIU NO ${marca.toUpperCase()}`
      : c.tipo === "pix-nao-pago" ? "PIX NÃO PAGO"
      : c.tipo === "erro-tecnico" ? "ERRO TÉCNICO NOSSO"
      : c.tipo === "tentou-nao-fechou" ? "TENTOU PAGAR E NÃO FECHOU"
      : c.jaComprou ? "JÁ É CLIENTE" : "ABANDONOU";

    L.push("=".repeat(70));
    L.push(`${i + 1}. ${c.email}`);
    L.push(`   ${caso} | carrinho R$ ${c.valor.toFixed(2)} | parou em ${c.etapa} | visitou ${c.visita}`);
    if (c.telefone) L.push(`   WhatsApp: ${c.telefone}`);
    if (c.motivo) {
      L.push(c.tipo === "cartao-recusado"
        ? `   (o banco disse: ${c.motivo})`
        : `   (${c.meio || "o gateway"} respondeu: ${c.motivo})`);
    }
    // O aviso de reincidencia vem ANTES do texto pronto, dentro da moldura.
    // Se ficasse depois, voce ja teria copiado a mensagem sem ver.
    if (c.vezes > 1) {
      L.push("");
      L.push(`   ATENCAO: esta e a ${c.vezes}a vez que esta pessoa cai na lista.`);
      L.push(`   Antes: ${resumoAparicoes(c.antes)}`);
      if (casoDeLigar(c)) {
        L.push(c.telefone
          ? `   >>> Ja recebeu mensagem e nao fechou. CONSIDERE LIGAR: ${c.telefone}`
          : "   >>> Ja recebeu mensagem e nao fechou, e nao ha telefone no cadastro."
            + " Vale mudar o texto em vez de repetir o de baixo.");
      } else {
        L.push("   Pondere: repetir o mesmo texto pode soar automatico.");
      }
    }
    L.push("=".repeat(70));
    L.push("");

    if (c.emailInvalido) {
      // Chegou aqui com telefone: o e-mail nao existe, entao nem gera o texto
      // de e-mail -- se estiver escrito, uma hora alguem manda.
      L.push("!! O E-MAIL DESTA PESSOA NAO EXISTE (deu hard bounce).");
      L.push("!! NAO mande e-mail: entrega repetida em caixa morta derruba a");
      L.push("!! reputacao do seu dominio e a mensagem dos outros clientes");
      L.push("!! comeca a cair no spam. Fale so pelo WhatsApp abaixo.");
      L.push("");
    } else if (c.tipo === "app-nao-concluiu") {
      // Nao afirma que ela desistiu NEM que foi reprovada: pelo lado da VTEX
      // as duas coisas chegam como "Checkout canceled". Texto que funciona
      // nos dois casos, e que abre a porta para outro meio de pagamento.
      L.push(`ASSUNTO: ${nome ? nome + ", faltou" : "Faltou"} só finalizar seu pedido`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Vi que você escolheu pagar o pedido de ${produto} com ${marca},`
        + " mas o pagamento não chegou a ser concluído por lá — às vezes o link"
        + " expira antes da gente terminar.");
      L.push("");
      L.push("Se quiser, eu te mando o link de novo. E se preferir, dá pra fechar");
      L.push("de outro jeito:");
      L.push("  • Pix à vista: aprova na hora");
      L.push(`  • Cartão: em até ${cfg("PARCELAS_MAX", "6")}x`);
      L.push("");
      L.push("Seu carrinho continua guardado do jeito que você deixou. Me responde");
      L.push("aqui dizendo o que fica melhor pra você que eu finalizo com você.");
    } else if (c.tipo === "pix-nao-pago") {
      L.push(`ASSUNTO: ${nome ? nome + ", seu" : "Seu"} Pix expirou — gero outro?`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Você gerou um Pix para o pedido de ${produto} e ele acabou vencendo`
        + " antes do pagamento — o código do Pix tem prazo curto mesmo.");
      L.push("");
      L.push("Consigo gerar outro agora, é rápido. Ou, se preferir cartão, também");
      L.push("dá. Seu carrinho está do jeito que você deixou.");
    } else if (c.tipo === "erro-tecnico") {
      // Aqui quem errou foi a loja. O texto pede desculpa e nao insinua nada
      // sobre o cartao ou o saldo da pessoa.
      L.push(`ASSUNTO: ${nome ? nome + ", o" : "O"} erro foi nosso — deixa eu resolver`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Você tentou fechar o pedido de ${produto} e deu um erro no nosso`
        + " sistema de pagamento. Não foi nada com você nem com seu cartão — o"
        + " problema foi do nosso lado, e eu peço desculpa.");
      L.push("");
      L.push("Já está funcionando. Se você tentar de novo agora deve passar, e se");
      L.push("preferir eu finalizo o pedido com você por aqui.");
    } else if (c.tipo === "tentou-nao-fechou") {
      L.push(`ASSUNTO: ${nome ? nome + ", seu" : "Seu"} pagamento não foi concluído — posso ajudar?`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Vi que você chegou a tentar pagar o pedido de ${produto}, mas a compra`
        + " não foi concluída.");
      L.push("");
      L.push("Me conta o que aconteceu na hora de pagar? Consigo finalizar com você");
      L.push("por Pix, cartão ou do jeito que for melhor.");
    } else if (c.tipo === "cartao-recusado") {
      L.push(`ASSUNTO: ${nome ? nome + ", seu" : "Seu"} pagamento não passou — posso ajudar?`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(/vencid/i.test(c.motivo || "")
        ? `Você tentou fechar o pedido de ${produto} e o banco recusou porque a`
          + " validade do cartão está vencida. Dá pra resolver rápido."
        : `Você tentou fechar o pedido de ${produto} e o pagamento não foi`
          + " aprovado pelo banco. Isso acontece bastante e quase nunca é problema"
          + " seu — às vezes é só o banco barrando compra pela internet.");
      L.push("");
      L.push("Duas saídas rápidas:");
      L.push("  • Pix: aprova na hora, sem depender do banco liberar");
      L.push("  • Outro cartão: seu carrinho está do jeito que você deixou");
      L.push("");
      L.push("Se preferir, me responde aqui que eu finalizo com você.");
    } else if (c.jaComprou) {
      L.push(`ASSUNTO: ${nome ? nome + ", que" : "Que"} bom te ver de novo por aqui`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Vi que você voltou na loja e separou ${produto}, mas não chegou a finalizar.`);
      L.push("");
      L.push("Se precisar de qualquer coisa — trocar tamanho, conferir prazo, ou se algo"
        + " não funcionou na hora de pagar — me responde aqui. Cliente de casa tem"
        + " atendimento direto comigo.");
    } else {
      L.push(`ASSUNTO: ${nome ? nome + ", " : ""}${produto} ainda está no seu carrinho`);
      L.push("");
      L.push(nome ? `Oi, ${nome}!` : "Oi!");
      L.push("");
      L.push(`Vi que você separou ${produto} lá na loja e não chegou a finalizar.`
        + " Continua guardado no seu carrinho.");
      L.push("");
      L.push("Se travou em alguma coisa — tamanho, frete, prazo de entrega — é só"
        + " responder este e-mail que eu te ajudo. Respondo pessoalmente.");
    }
    if (!c.emailInvalido) {
      L.push("");
      L.push("Um abraço,");
      L.push(ASSINATURA);
    }
    L.push("");

    if (c.telefone) {
      L.push(`--- versão WhatsApp (${c.telefone}) ---`);
      L.push(`Oi${nome ? ", " + nome : ""}! Aqui é ${cfg("REMETENTE_NOME") ? cfg("REMETENTE_NOME") + ", d" : "d"}a ${LOJA_NOME}.`);
      L.push(
        c.tipo === "cartao-recusado"
          ? `Vi que você tentou fechar o pedido de ${produto} e o pagamento não`
            + " passou. Quer que eu te mande um Pix pra finalizar? Aprova na hora."
        : c.tipo === "app-nao-concluiu"
          ? `Vi que você escolheu pagar ${produto} com ${marca} e o pagamento não`
            + " foi concluído por lá. Quer que eu te mande o link de novo, ou"
            + " prefere fechar por Pix ou cartão?"
        : c.tipo === "pix-nao-pago"
          ? `Vi que o Pix do seu pedido de ${produto} venceu antes do pagamento.`
            + " Quer que eu gere outro? É rápido."
        : c.tipo === "erro-tecnico"
          ? `Você tentou fechar o pedido de ${produto} e deu erro no nosso sistema`
            + " de pagamento — foi falha nossa, desculpa. Já está funcionando:"
            + " quer que eu finalize com você por aqui?"
        : c.tipo === "tentou-nao-fechou"
          ? `Vi que você tentou pagar o pedido de ${produto} e não foi concluído.`
            + " Me conta o que travou? Consigo finalizar com você por aqui."
          : `Vi que você separou ${produto} e não chegou a finalizar. Ficou alguma`
            + " dúvida de tamanho ou frete? Posso te ajudar por aqui.");
      L.push("");
    }
  });

  fs.writeFileSync(meuArquivo("mensagens-para-enviar.txt"), L.join("\r\n"), "utf8");
}

/** Grava o CSV. Se o arquivo estiver aberto no Excel o Windows trava a escrita
 *  (EBUSY) -- nesse caso grava ao lado com a data no nome, em vez de perder a
 *  rodada inteira depois de ja ter puxado tudo da API. */
function csv(arquivo, cabecalho, linhas) {
  const limpa = (v) => String(v ?? "").replace(/;/g, ",").replace(/[\r\n]+/g, " ");
  const texto = "﻿" + [cabecalho, ...linhas].map((l) => l.map(limpa).join(";")).join("\n");
  try {
    fs.writeFileSync(meuArquivo(arquivo), texto, "utf8");
    return arquivo;
  } catch (e) {
    if (e.code !== "EBUSY" && e.code !== "EPERM") throw e;
    const alt = arquivo.replace(/\.csv$/, `-${iso(HOJE)}.csv`);
    fs.writeFileSync(meuArquivo(alt), texto, "utf8");
    console.log(`   (${arquivo} estava aberto no Excel -- gravei como ${alt})`);
    return alt;
  }
}

async function main() {
  console.log(`janela: ${DE} a ${iso(HOJE)} (${DIAS} dias)`);
  const cache = leHistorico();
  const historico = cache.emails;
  const histAparicoes = leAparicoes();
  const HOJE_ISO = iso(HOJE);
  const [perfil, comprou, txs] = await Promise.all([perfis(), compradores(), transacoes()]);
  console.log(`${perfil.length} perfis tocaram o checkout | ${comprou.size} viraram pedido` +
    ` | ${txs.length} transacoes no gateway`);

  // Consolida o gateway por e-mail: e aqui que a fraude aparece.
  const gw = new Map();
  const porDocumento = new Map();
  const cartoesPorCpf = new Map();
  for (const t of txs) {
    if (!t.email) continue;
    const a = gw.get(t.email) ||
      { tentativas: 0, cartoes: new Set(), ips: new Set(), motivo: "", meio: "",
        documento: "", quando: [], nome: "", telefone: "", uf: "" };
    a.tentativas++;
    if (t.quando) a.quando.push(t.quando);
    t.cartoes.forEach((c) => a.cartoes.add(c));
    if (t.ip) a.ips.add(t.ip);
    a.motivo = t.motivo || a.motivo;
    a.meio = t.meio || a.meio;
    a.documento = t.documento || a.documento;
    a.nome = t.nome || a.nome;
    a.telefone = t.telefone || a.telefone;
    a.uf = t.uf || a.uf;
    gw.set(t.email, a);
    if (t.documento) {
      const s = porDocumento.get(t.documento) || new Set();
      s.add(t.email);
      porDocumento.set(t.documento, s);

      // Cartoes por CPF, nao so por e-mail.
      //
      // O atacante de jul-ago/2026 troca de e-mail a cada tentativa e mantem o
      // CPF: 31 tentativas, 27 cartoes distintos, 25 e-mails. Contado por
      // e-mail cada um aparece com UM cartao e nada dispara. Contado por
      // documento, o mesmo ataque salta.
      //
      // Aferido em 04/09/2026 sobre 90 dias: por e-mail, zero casos com 3+
      // cartoes; por CPF, um caso -- com zero compras. Nenhum cliente real
      // chegou a 3 cartoes em 24h por nenhum dos dois criterios.
      const cs = cartoesPorCpf.get(t.documento) || new Set();
      t.cartoes.forEach((c) => cs.add(c));
      cartoesPorCpf.set(t.documento, cs);
    }
  }

  const cacheSku = new Map();
  let ajudar = [];
  const descartados = [];
  // Terceira faixa, criada em 31/08/2026. DOIS cartoes distintos nao e corte
  // nem cliente: cliente real repete O MESMO cartao, nao troca de cartao. Mas
  // dois tambem nao provam ataque. Antes disso o corte era so 3+, e quem tinha
  // 2 caia direto em clientes-para-ajudar -- e casos suspeitos foram parar na
  // lista de recuperacao assim. Agora
  // ficam de fora das duas listas, numa terceira, para voce olhar.
  const olhar = [];

  // Clientes que voce ja analisou e confirmou que sao reais. Ver liberados.json
  // -- cada um com o motivo escrito, que e o que voce vai ler daqui a tres
  // meses para lembrar por que aquele nome esta ali.
  const liberados = lerLiberados();

  // Hard bounce: a caixa nao existe. Reenviar nao e so inutil -- entrega
  // repetida em endereco morto derruba a reputacao do dominio de envio, e ai a
  // mensagem dos OUTROS clientes comeca a cair no spam.
  const naoExiste = lerNaoExiste();

  for (const p of perfil) {
    const email = (p.email || "").toLowerCase();
    if (!email) continue;
    if (comprou.has(email) && comprou.get(email).autorizado) continue;  // comprou, nao esta travado

    const g = gw.get(email);
    const cpfDeVarios = g && g.documento &&
      (porDocumento.get(g.documento) || new Set()).size > 1;

    // Quantos cartoes distintos este CPF queimou, somando TODOS os e-mails
    // dele. Nao confundir com cpfDeVarios: "CPF em dois e-mails" e sinal
    // fraco (familia, recadastro); "3 cartoes no mesmo CPF" e sinal duro.
    const cartoesDoCpf = (g && g.documento)
      ? (cartoesPorCpf.get(g.documento) || new Set()).size : 0;

    const bloqEmail = BLOQUEADOS.emails.has(email);
    const bloqCpf = !!(g && g.documento) && BLOQUEADOS.cpfs.has(hashCpf(g.documento));
    const jaBloqueado = bloqEmail && bloqCpf ? "sim (e-mail e CPF)"
      : bloqEmail ? "sim (e-mail)" : bloqCpf ? "sim (CPF)" : "";

    let corte = null;
    // Ja bloqueado e caso encerrado: sai das duas listas de decisao e vai para
    // a de descartados, para ficar registrado sem pedir sua atencao de novo.
    if (jaBloqueado) corte = `ja bloqueado no validador -- ${jaBloqueado}`;
    else if (ehContaDaCasa(email)) corte = "conta de teste da loja";
    else if (DESCARTAVEL.test(email)) corte = "dominio de e-mail descartavel";
    else if (g && g.cartoes.size >= 3) corte = `${g.cartoes.size} cartoes diferentes no mesmo e-mail`;
    // Antes do cpfDeVarios de proposito: os dois batem no mesmo caso, mas so
    // este e sinal duro o bastante para o auto-bloqueio. Se o texto do corte
    // saisse como "CPF usado por N e-mails", o registro no CSV nao diria por
    // que a pessoa foi bloqueada sozinha.
    else if (cartoesDoCpf >= 3) corte = `${cartoesDoCpf} cartoes diferentes no mesmo CPF (${g.documento})`;
    else if (cpfDeVarios) corte = `CPF ${g.documento} usado por ${porDocumento.get(g.documento).size} e-mails`;
    else if (SEM_SENTIDO.test(email)) corte = "e-mail sem intencao de compra";
    else if (TYPO.test(email)) corte = "dominio digitado errado -- o e-mail nao existe";

    const etapa = (p.checkouttag && p.checkouttag.DisplayValue) || "";
    const linha = {
      email,
      nome: [p.firstName, p.lastName].filter(Boolean).join(" ") || (g && g.nome) || "",
      telefone: p.homePhone || "",
      valor: p.rclastcartvalue || 0,
      etapa: etapa || "(nao registrada)",
      visita: (p.rclastsessiondate || p.updatedIn || "").slice(0, 10),
      sku: (String(p.rclastcart || "").match(/sku=(\d+)/) || [])[1] || "",
      tentativas: g ? g.tentativas : 0,
      cartoes: g ? g.cartoes.size : 0,
      // Identificadores da tentativa. Sem eles, todo atacante novo obriga uma
      // garimpagem manual so para descobrir o que bloquear. Vao apenas para o
      // fraude-descartada.csv, que fica em saida/ (fora do git).
      cpf: g ? g.documento : "",
      jaBloqueado,
      // O SINAL, separado do texto do corte. Preciso disto porque quem ja tem
      // o CPF bloqueado passa a ter corte "ja bloqueado", e ai o e-mail dele
      // -- que ainda esta livre -- escapava do auto-bloqueio.
      cartoesAlto: !!(g && (g.cartoes.size >= 3 || cartoesDoCpf >= 3)),
      cartoesNoCpf: cartoesDoCpf,
      sinaisCadastro: sinaisCadastro(p, email, g).join(" | "),
      bloqEmail,
      bloqCpf,
      // Horario da 1a e da ultima tentativa. Serve para saber se uma tentativa
      // passou ANTES de um bloqueio entrar no ar ou se furou o bloqueio.
      primeira: g && g.quando.length ? g.quando.slice().sort()[0] : "",
      ultima: g && g.quando.length ? g.quando.slice().sort().pop() : "",
      ips: g ? [...g.ips].join(" ") : "",
      listaCartoes: g ? [...g.cartoes].join(" ") : "",
      motivo: g ? g.motivo : "",
      meio: g ? g.meio : "",
      jaComprou: historico[email] || null,
      // Vezes que esta pessoa JA entrou na lista antes de hoje. Nao filtra
      // nada -- e informacao para voce ponderar, nao criterio de corte.
      //
      // Tira a data de hoje: rodar o script duas vezes no mesmo dia nao pode
      // fazer a rodada da manha virar "aparicao anterior" da rodada da tarde,
      // com a lista inteira acusando 2a vez e mandando voce ligar para todo
      // mundo. A gravacao ja deduplica por data; a contagem tambem precisa.
      antes: (histAparicoes.emails[email] || []).filter((a) => a.data !== HOJE_ISO),
      emailInvalido: naoExiste.has(email),
    };
    // Quem voce ja analisou e concluiu que e cliente de verdade nao volta para
    // a fila de duvida toda semana. Sem isto, o mesmo nome reaparece em
    // para-olhar.csv em toda segunda-feira e voce decide de novo o mesmo caso
    // -- e decisao repetida acaba virando decisao no automatico.
    //
    // A liberacao vale SO para a lista de duvida. Se a pessoa aparecer um dia
    // com sinal duro (3+ cartoes distintos), ela cai em descartados como
    // qualquer um: liberar nao e dar salvo-conduto, e dizer que DOIS cartoes
    // naquele caso ja foram explicados.
    const liberada = liberados.has(email);

    if (corte) descartados.push({ ...linha, corte });
    else if (!liberada && g && g.cartoes.size === 2) {
      olhar.push({ ...linha, corte: "2 cartoes diferentes no mesmo e-mail" });
    } else if (!liberada && linha.sinaisCadastro.split("|").length >= 2 && !linha.jaComprou) {
      // Cadastro incoerente em dois ou mais pontos, sem historico de compra.
      // Vai para revisao, nao para bloqueio.
      olhar.push({ ...linha, corte: "cadastro incoerente" });
    }
    else if (linha.valor > 0) ajudar.push(linha);
  }

  ajudar.sort((a, b) => b.valor - a.valor);
  for (const c of ajudar) {
    c.produto = await nomeDoProduto(c.sku, cacheSku);
    c.vezes = c.antes.length + 1;          // contando a de hoje
    c.tipo = tipoDeTrava(c);
  }

  // E-mail morto E sem telefone = nao ha por onde falar com a pessoa. Sai da
  // lista de recuperacao (nao adianta gerar um texto que nunca sera enviado) e
  // vai para um arquivo proprio, para o valor perdido ficar visivel sem custar
  // seu tempo toda semana. Quem tem telefone CONTINUA na lista: o e-mail esta
  // morto, o WhatsApp nao.
  const semContato = ajudar.filter((c) => c.emailInvalido && !c.telefone);
  ajudar = ajudar.filter((c) => !(c.emailInvalido && !c.telefone));

  // So agora, depois de classificar, os compradores desta janela entram no
  // historico -- senao quem comprou nesta semana ja sairia como "ja era
  // cliente". (Na versao original esta chamada faltava e a coluna
  // ja_comprou_antes nunca enchia.)
  try { gravaHistorico(cache, comprou); }
  catch (e) { console.log(`   (nao consegui gravar o historico de compradores: ${e.code || e.message})`); }

  if (SO_BLOQUEIO) {
    if (AUTO_BLOQUEAR) autoBloquear(descartados);
    console.log("\n(--so-bloqueio: listas de recuperacao nao foram tocadas)");
    return;
  }

  csv("clientes-para-ajudar.csv",
    ["email", "nome", "telefone", "valor_carrinho", "parou_em", "ultima_visita",
      "produto_no_carrinho", "ja_comprou_antes", "tentou_pagar", "meio",
      "motivo_da_recusa", "o_que_travou", "abordagem",
      // Historico: quantas vezes esta pessoa ja caiu nesta lista e o detalhe
      // de cada vez. Serve para voce decidir se repete a mensagem, se muda o
      // texto ou se liga.
      "vezes_na_lista", "vezes_anteriores"],
    ajudar.map((c) => [c.email, c.nome, c.telefone, c.valor.toFixed(2), c.etapa,
      c.visita, c.produto,
      c.jaComprou ? `sim -- ${c.jaComprou.n} pedido(s), ultimo em ${c.jaComprou.ultima}` : "nao",
      c.tentativas ? `${c.tentativas}x` : "nao", c.meio, c.motivo, c.tipo,
      casoDeLigar(c) ? `${c.vezes}a vez na lista -- considerar LIGAR`
        : c.tipo !== "abandonou" ? ABORDAGEM[c.tipo]
        : c.jaComprou ? "ja e cliente e voltou -- tratar pelo nome"
        : ABORDAGEM.abandonou,
      c.vezes, resumoAparicoes(c.antes)]));

  if (semContato.length) {
    csv("sem-como-contatar.csv",
      ["email", "valor_carrinho", "parou_em", "ultima_visita",
        "produto_no_carrinho", "o_que_travou", "por_que"],
      semContato.map((c) => [c.email, c.valor.toFixed(2), c.etapa, c.visita,
        c.produto, c.tipo, "e-mail deu hard bounce e nao ha telefone no cadastro"]));
  }

  csv("fraude-descartada.csv",
    ["email", "nome", "cpf", "ja_bloqueado", "motivo_do_corte", "sinais_cadastro",
     // cartoes_no_cpf soma os cartoes de TODOS os e-mails do mesmo CPF.
       // Quando o atacante troca de e-mail a cada tentativa,
       // cartoes_distintos fica em 1 e so esta coluna mostra o tamanho
       // real do que ele queimou.
       "tentativas", "cartoes_distintos", "cartoes_no_cpf", "cartoes_usados", "ips",
     "primeira_tentativa", "ultima_tentativa", "valor_carrinho", "ultima_visita"],
    descartados.map((c) => [c.email, c.nome, c.cpf, c.jaBloqueado, c.corte, c.sinaisCadastro,
      c.tentativas, c.cartoes, c.cartoesNoCpf || 0, c.listaCartoes, c.ips, c.primeira, c.ultima,
      c.valor.toFixed(2), c.visita]));

  csv("para-olhar.csv", ["email", "nome", "cpf", "ja_bloqueado", "motivo_do_corte", "sinais_cadastro",
     // cartoes_no_cpf soma os cartoes de TODOS os e-mails do mesmo CPF.
       // Quando o atacante troca de e-mail a cada tentativa,
       // cartoes_distintos fica em 1 e so esta coluna mostra o tamanho
       // real do que ele queimou.
       "tentativas", "cartoes_distintos", "cartoes_no_cpf", "cartoes_usados", "ips",
     "primeira_tentativa", "ultima_tentativa", "valor_carrinho", "ultima_visita"], olhar.map((c) => [c.email, c.nome, c.cpf, c.jaBloqueado, c.corte, c.sinaisCadastro,
      c.tentativas, c.cartoes, c.cartoesNoCpf || 0, c.listaCartoes, c.ips, c.primeira, c.ultima,
      c.valor.toFixed(2), c.visita]));

  const recusados = ajudar.filter((c) => c.tipo === "cartao-recusado");
  const total = ajudar.reduce((s, c) => s + c.valor, 0);
  console.log(`\n${ajudar.length} clientes para contatar -- R$ ${total.toFixed(2)} em carrinhos`);
  if (recusados.length) {
    console.log(`   ${recusados.length} com cartao recusado (abordagem diferente: oferecer outro meio)`);
  }
  for (const [tipo, rotulo] of [
    ["app-nao-concluiu", "escolheu Pagaleve/PicPay e nao concluiu la (NAO e cartao recusado)"],
    ["pix-nao-pago", "gerou Pix e nao pagou"],
    ["erro-tecnico", "erro tecnico no pagamento -- nao foi culpa do cliente"],
    ["tentou-nao-fechou", "tentou pagar e nao fechou"],
  ]) {
    const n = ajudar.filter((c) => c.tipo === tipo).length;
    if (n) console.log(`   ${n} ${rotulo}`);
  }
  console.log(`   ${ajudar.filter((c) => c.jaComprou).length} ja compraram antes (tratar pelo nome, nao como lead novo)`);
  const repetidos = ajudar.filter((c) => c.vezes > 1);
  if (repetidos.length) {
    console.log(`   ${repetidos.length} ja estiveram nesta lista antes (historico ao lado do nome)`);
  }
  console.log(`${descartados.length} descartados -- conferir em fraude-descartada.csv`);
  if (semContato.length) {
    const perdido = semContato.reduce((t, c) => t + c.valor, 0);
    console.log(`${semContato.length} SEM COMO CONTATAR -- R$ ${perdido.toFixed(2)}` +
      " em carrinhos (e-mail nao existe, sem telefone)");
    for (const c of semContato) {
      console.log(`   ${c.email}  R$${c.valor.toFixed(2)}  ${c.visita}`);
    }
  }
  if (olhar.length) {
    console.log(`${olhar.length} EM DUVIDA (2 cartoes distintos) -- conferir em para-olhar.csv`);
    for (const c of olhar) {
      console.log(`   ${c.email}  cpf ${c.cpf || "?"}  ${c.listaCartoes}  ${c.primeira.slice(0, 16)}`);
    }
  }
  if (ajudar.length) {
    console.log("\n   valor | parou em          | visita     | e-mail");
    for (const c of ajudar.slice(0, 15)) {
      console.log(`${("R$" + c.valor.toFixed(2)).padStart(9)} | ${c.etapa.padEnd(17)}` +
        ` | ${c.visita} | ${c.email}` +
        `${c.tipo === "cartao-recusado" ? "  <- cartao recusado"
           : c.tipo === "app-nao-concluiu" ? `  <- nao concluiu no ${marcaDoMeio(c.meio)}`
           : c.tipo === "pix-nao-pago" ? "  <- Pix nao pago"
           : c.tipo === "erro-tecnico" ? "  <- ERRO TECNICO nosso"
           : c.tipo === "tentou-nao-fechou" ? "  <- tentou pagar" : ""}` +
        `${c.jaComprou ? "  <- JA E CLIENTE" : ""}` +
        `${c.vezes > 1 ? `  <- ${c.vezes}a VEZ NA LISTA` : ""}`);
    }
    if (ajudar.length > 15) {
      console.log(`   ... mais ${ajudar.length - 15} em clientes-para-ajudar.csv`);
    }
  }
  // Os reincidentes com o historico aberto. Fica no e-mail de proposito: e a
  // informacao que decide entre mandar a mesma mensagem de novo e ligar.
  if (repetidos.length) {
    console.log("\nJA ESTIVERAM NESTA LISTA -- ponderar antes de mandar de novo");
    for (const c of repetidos) {
      console.log(`   ${c.email}  (${c.vezes}a vez)${casoDeLigar(c) ? "  <- CONSIDERAR LIGAR" : ""}`);
      console.log(`      hoje: R$${c.valor.toFixed(2)} (${c.etapa})`);
      console.log(`      antes: ${resumoAparicoes(c.antes)}`);
      if (casoDeLigar(c) && c.telefone) console.log(`      telefone: ${c.telefone}`);
    }
  }
  mensagens(ajudar);
  gravaAparicoes(histAparicoes, ajudar);
  if (AUTO_BLOQUEAR) autoBloquear(descartados);
  console.log("");
  console.log("gravado em saida/clientes-travados/:");
  console.log("   mensagens-para-enviar.txt  <- OS TEXTOS PRONTOS, copiar e colar");
  console.log("   clientes-para-ajudar.csv   <- a lista, para conferir");
  console.log("   fraude-descartada.csv      <- o que foi cortado e por que");
  console.log("   para-olhar.csv             <- 2 cartoes: nem fraude nem cliente, voce decide");
  if (semContato.length) {
    console.log("   sem-como-contatar.csv      <- e-mail morto e sem telefone: nao da para falar");
  }
}

main();
