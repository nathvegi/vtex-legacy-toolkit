/**
 * Investigacao de CARD TESTING na VTEX.
 *
 * Cruza tres APIs para montar o quadro completo de cada tentativa:
 *   - OMS            -> pedido, cliente, endereco, status
 *   - Payments       -> motivo real da recusa (o OMS so diz "canceled")
 *   - Transaction    -> IP, device (macId), sessionId, userAgent
 *
 * Gera em saida/vtex-export-oms/:
 *   vtex_dados.json           -> tudo, lido pelo planilha-card-testing.mjs
 *   pedidos_vtex.csv          -> uma linha por pedido, com todos os campos
 *   card_testing_grupos.csv   -> agrupamentos suspeitos (IP / device / email / CPF)
 *   card_testing_pedidos.csv  -> evidencia por pedido negado (para chamado na VTEX)
 *
 * USO (Node 18+):
 *   npm run card-testing                                  -> ultimos 30 dias
 *   npm run card-testing -- 2026-09-01 2026-09-30         -> periodo escolhido
 *
 * Lento de proposito (3 chamadas por pedido, em sequencia): use no periodo
 * curto que o extrai-infra ou o mapa-mensal ja apontaram, nunca no ano todo.
 */

import { ACCOUNT, BASE, H, pastaDe } from "../lib/env.mjs";

const meuArquivo = (nome) => pastaDe("vtex-export-oms", nome);

// Aceita as datas por argumento (AAAA-MM-DD). Sem argumento, usa o periodo abaixo.
const diaInicial = (d) => `${d}T00:00:00.000Z`;
const diaFinal   = (d) => `${d}T23:59:59.999Z`;

// Sem argumento: ultimos 30 dias.
const _hoje = new Date();
const _ha30 = new Date(_hoje.getTime() - 30 * 864e5);
const _iso = (d) => d.toISOString().slice(0, 10);
const DE  = process.argv[2] ? diaInicial(process.argv[2]) : diaInicial(_iso(_ha30));
const ATE = process.argv[3] ? diaFinal(process.argv[3])   : diaFinal(_iso(_hoje));

if (process.argv[2] && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(process.argv[2])) {
  console.error("Data inicial invalida. Use o formato AAAA-MM-DD, ex: 2026-09-01");
  process.exit(1);
}
if (process.argv[3] && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(process.argv[3])) {
  console.error("Data final invalida. Use o formato AAAA-MM-DD, ex: 2026-09-30");
  process.exit(1);
}

console.log(`Periodo: ${DE.slice(0,10)} ate ${ATE.slice(0,10)}`);

// ---------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, tentativa = 1) {
  const res = await fetch(url, { headers: H });
  if (res.status === 429 && tentativa <= 5) {
    await sleep(2000 * tentativa);
    return get(url, tentativa + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} :: ${url}`);
  return res.json();
}

// Nao explode quando o pedido nao tem transacao (ex.: pedido incompleto)
async function getOpcional(url) {
  try {
    return await get(url);
  } catch {
    return null;
  }
}

async function listarIds() {
  const ids = [];
  let page = 1;
  while (true) {
    const url =
      `${BASE}/api/oms/pvt/orders` +
      `?f_creationDate=creationDate:[${DE} TO ${ATE}]` +
      `&per_page=100&page=${page}&orderBy=creationDate,asc`;
    const data = await get(url);
    const lote = data.list ?? [];
    lote.forEach((o) => ids.push(o.orderId));
    const totalPages = data.paging?.pages ?? 1;
    console.log(`  pagina ${page}/${totalPages} -> ${lote.length} pedidos`);
    if (page >= totalPages || lote.length === 0) break;
    page++;
    await sleep(300);
  }
  return ids;
}

// O OMS colapsa tudo que nao autorizou em "canceled"; aqui recuperamos a verdade
function classificar(o, pgto) {
  const negado =
    pgto?.connectorResponse?.status === "denied" ||
    /recusad|negad|denied|insufici/i.test(pgto?.returnMessage ?? "");

  if (o.isCompleted === false) return "Incompleto";

  switch (o.status) {
    case "invoiced":            return "Faturado";
    case "payment-approved":    return "Pagamento aprovado";
    case "handling":
    case "start-handling":
    case "ready-for-handling":  return "Pronto para manuseio";
    case "payment-pending":     return negado ? "Pagamento negado" : "Pagamento pendente";
    case "waiting-for-sellers-confirmation":
    case "window-to-cancel":    return "Aguardando autorizacao";
    case "canceled": {
      if (negado) return "Pagamento negado";
      if (!o.authorizedDate) {
        if (o.cancellationData?.RequestedByUser) return "Cancelado pelo cliente (sem pagar)";
        return "Aguardando autorizacao (expirou e foi cancelado)";
      }
      return "Cancelado apos aprovacao";
    }
    default:                    return o.statusDescription || o.status || "";
  }
}

const campo = (fields, nome) =>
  (fields ?? []).find((f) => f.name === nome)?.value ?? "";

// A VTEX mascara o email com sufixo "-123456b.ct.vtex.com.br"; sem tirar isso
// todo email vira unico e o agrupamento por email nao acha nada
const emailReal = (e) => String(e ?? "").replace(/-\d+b?\.ct\.vtex\.com\.br$/i, "");

async function detalhar(ids) {
  const linhas = [];
  for (let i = 0; i < ids.length; i++) {
    try {
      const o = await get(`${BASE}/api/oms/pvt/orders/${ids[i]}`);
      const c  = o.clientProfileData ?? {};
      const a  = o.shippingData?.address ?? {};
      const tx = o.paymentData?.transactions?.[0] ?? {};
      const p  = tx.payments?.[0] ?? {};

      // Payments API: motivo real da recusa + dados de origem (IP, device)
      let pgto = null;
      let trans = null;
      if (tx.transactionId) {
        const lista = await getOpcional(
          `${BASE}/api/payments/pvt/transactions/${tx.transactionId}/payments`
        );
        pgto = Array.isArray(lista) ? lista[0] : null;
        await sleep(120);
        trans = await getOpcional(
          `${BASE}/api/payments/pvt/transactions/${tx.transactionId}`
        );
        await sleep(120);
      }
      const f = trans?.fields;

      linhas.push({
        pedido: o.orderId,
        sequencia: o.sequence ?? "",
        data: o.creationDate ?? "",
        situacao_real: classificar(o, pgto),
        status_vtex: o.status ?? "",
        motivo_pagamento: pgto?.returnMessage ?? "",
        codigo_retorno: pgto?.returnCode ?? "",
        status_adquirente: pgto?.connectorResponse?.status ?? "",
        adquirente: pgto?.connector ?? "",
        transaction_id: tx.transactionId ?? "",
        payment_id: p.id ?? pgto?.id ?? "",
        // --- sinais de card testing ---
        ip: campo(f, "ip"),
        device_id: campo(f, "macId"),
        session_id: campo(f, "sessionId"),
        user_agent: campo(f, "userAgent"),
        // --- identificacao ---
        nome: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim(),
        cpf: c.document ?? "",
        email: emailReal(c.email),
        email_dominio: emailReal(c.email).split("@")[1] ?? "",
        telefone: c.phone ?? "",
        cep: a.postalCode ?? "",
        cidade: a.city ?? "",
        uf: a.state ?? "",
        valor: ((o.value ?? 0) / 100).toFixed(2),
        // --- cartao ---
        meio_pagamento: p.paymentSystemName ?? "",
        bandeira: p.group ?? "",
        bin: p.firstDigits ?? "",
        finais: p.lastDigits ?? "",
        tid: p.tid ?? pgto?.tid ?? "",
        parcelas: p.installments ?? "",
        autorizado_em: o.authorizedDate ?? "",
        utm_source: o.marketingData?.utmSource ?? "",
        utm_campaign: o.marketingData?.utmCampaign ?? "",
      });
    } catch (e) {
      console.warn(`  ! falha em ${ids[i]}: ${e.message}`);
    }
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${ids.length} detalhados`);
    await sleep(180);
  }
  return linhas;
}

// Card testing = muitos cartoes distintos vindo da mesma origem, quase tudo negado
function clusters(linhas) {
  const chaves = [
    ["IP", "ip"],
    ["Device", "device_id"],
    ["Email", "email"],
    ["CPF", "cpf"],
  ];
  const saida = [];
  for (const [rotulo, k] of chaves) {
    const grupos = {};
    for (const l of linhas) {
      const v = l[k];
      if (!v) continue;
      (grupos[v] ??= []).push(l);
    }
    for (const [valor, itens] of Object.entries(grupos)) {
      const negadas = itens.filter((l) => l.situacao_real === "Pagamento negado").length;
      const cartoes = new Set(itens.map((l) => `${l.bin}${l.finais}`).filter((x) => x));
      // Card testing = varios cartoes na mesma origem E quase tudo recusado.
      // Cliente legitimo que erra o cartao repete o MESMO cartao; ataque troca.
      if (cartoes.size < 2 || negadas < 2 || negadas / itens.length < 0.8) continue;
      const datas = itens.map((l) => l.data).sort();
      saida.push({
        agrupado_por: rotulo,
        identificador: valor,
        tentativas: itens.length,
        negadas,
        cartoes_distintos: cartoes.size,
        cpfs_distintos: new Set(itens.map((l) => l.cpf).filter((x) => x)).size,
        emails_distintos: new Set(itens.map((l) => l.email).filter((x) => x)).size,
        valor_tentado: itens
          .reduce((s, l) => s + Number(l.valor || 0), 0)
          .toFixed(2),
        primeira_tentativa: (datas[0] ?? "").slice(0, 16).replace("T", " "),
        ultima_tentativa: (datas[datas.length - 1] ?? "").slice(0, 16).replace("T", " "),
      });
    }
  }
  return saida.sort(
    (a, b) => b.cartoes_distintos - a.cartoes_distintos || b.negadas - a.negadas
  );
}

// Provedores de massa: o dominio sozinho nao diz nada. Fora dessa lista,
// dominio repetido em pedido negado e quase sempre email descartavel.
const DOMINIOS_COMUNS = new Set([
  "gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "yahoo.com.br",
  "icloud.com", "live.com", "bol.com.br", "uol.com.br", "terra.com.br",
  "globo.com", "me.com", "msn.com",
]);

// Uma linha por pedido negado, pronta para abrir chamado na VTEX.
// Em vez de rotulos internos, cada coluna diz um numero verificavel:
// quantos OUTROS pedidos negados repetem aquele mesmo CPF / IP / device / email.
function suspeitos(linhas) {
  const negados = linhas.filter((l) => l.situacao_real === "Pagamento negado");

  // Quantos negados existem para cada valor de cada atributo
  const contar = (campo) => {
    const mapa = {};
    for (const l of negados) if (l[campo]) mapa[l[campo]] = (mapa[l[campo]] ?? 0) + 1;
    return mapa;
  };
  const porCpf = contar("cpf");
  const porIp = contar("ip");
  const porDevice = contar("device_id");
  const porEmail = contar("email");

  // Cartoes distintos usados pelo mesmo CPF: o indicador mais forte de card testing
  const cartoesPorCpf = {};
  for (const l of negados) {
    if (!l.cpf) continue;
    (cartoesPorCpf[l.cpf] ??= new Set()).add(`${l.bin}${l.finais}`);
  }

  return negados
    .map((l) => {
      const mesmoCpf = (porCpf[l.cpf] ?? 1) - 1;
      const mesmoIp = (porIp[l.ip] ?? 1) - 1;
      const mesmoDevice = (porDevice[l.device_id] ?? 1) - 1;
      const mesmoEmail = (porEmail[l.email] ?? 1) - 1;
      const cartoesDoCpf = cartoesPorCpf[l.cpf]?.size ?? 0;

      const indicios = [];
      if (cartoesDoCpf >= 3) indicios.push(`${cartoesDoCpf} cartoes diferentes no mesmo CPF`);
      if (mesmoIp >= 1) indicios.push(`${mesmoIp + 1} recusas no mesmo IP`);
      if (mesmoDevice >= 1) indicios.push(`${mesmoDevice + 1} recusas no mesmo dispositivo`);
      if (!DOMINIOS_COMUNS.has(l.email_dominio)) indicios.push("e-mail descartavel");

      return {
        pedido: l.pedido,
        data_pedido: l.data.slice(0, 16).replace("T", " "),
        situacao: "Pagamento negado (cancelado automaticamente pela VTEX)",
        valor_tentado: l.valor,
        motivo_recusa_adquirente: l.motivo_pagamento,
        codigo_retorno: l.codigo_retorno,
        adquirente: l.adquirente,
        transaction_id: l.transaction_id,
        payment_id: l.payment_id,
        tid: l.tid,
        bandeira: l.meio_pagamento,
        cartao_bin: l.bin,
        cartao_finais: l.finais,
        nome_informado: l.nome,
        cpf_informado: l.cpf,
        email_informado: l.email,
        telefone_informado: l.telefone,
        cidade: l.cidade,
        uf: l.uf,
        ip_origem: l.ip,
        dispositivo_id: l.device_id,
        origem_trafego: l.utm_source,
        // --- evidencias: contam OUTROS pedidos negados com o mesmo dado ---
        outros_negados_mesmo_cpf: mesmoCpf,
        outros_negados_mesmo_ip: mesmoIp,
        outros_negados_mesmo_dispositivo: mesmoDevice,
        outros_negados_mesmo_email: mesmoEmail,
        cartoes_distintos_usados_por_este_cpf: cartoesDoCpf,
        email_dominio_descartavel: DOMINIOS_COMUNS.has(l.email_dominio) ? "NAO" : "SIM",
        indicios_de_card_testing: indicios.join("; ") || "nenhum indicio de repeticao",
      };
    })
    .sort((a, b) => (a.cpf_informado + a.data_pedido).localeCompare(b.cpf_informado + b.data_pedido));
}

function paraCsv(linhas) {
  if (!linhas.length) return "";
  const cols = Object.keys(linhas[0]);
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [
    cols.join(";"),
    ...linhas.map((l) => cols.map((k) => esc(l[k])).join(";")),
  ].join("\n");
}

const fs = await import("node:fs/promises");

console.log("1) listando pedidos do periodo...");
const ids = await listarIds();
console.log(`   total: ${ids.length} pedidos\n`);

console.log("2) buscando detalhes (OMS + pagamento + origem)...");
const linhas = await detalhar(ids);

const cl = clusters(linhas);
const susp = suspeitos(linhas);

const porSituacao = linhas.reduce((acc, l) => {
  acc[l.situacao_real] = (acc[l.situacao_real] ?? 0) + 1;
  return acc;
}, {});

// O planilha-card-testing.mjs le este JSON para montar a planilha formatada
await fs.writeFile(
  meuArquivo("vtex_dados.json"),
  JSON.stringify(
    { periodo: { de: DE, ate: ATE }, resumo: porSituacao, suspeitos: susp, grupos: cl, pedidos: linhas },
    null,
    1
  ),
  "utf8"
);

// CSV continua saindo, mas nao derruba a execucao se estiver aberto no Excel
for (const [arquivo, dados] of [
  ["pedidos_vtex.csv", linhas],
  ["card_testing_grupos.csv", cl],
  ["card_testing_pedidos.csv", susp],
]) {
  try {
    await fs.writeFile(meuArquivo(arquivo), "﻿" + paraCsv(dados), "utf8");
  } catch (e) {
    console.warn(`  ! nao consegui gravar ${arquivo} (aberto no Excel?): ${e.code}`);
  }
}

console.log("\nOK -> vtex_dados.json (+ CSVs)");
console.log(`${linhas.length} pedidos exportados\n`);
console.log("Situacao real:");
Object.entries(porSituacao)
  .sort((a, b) => b[1] - a[1])
  .forEach(([s, n]) => console.log(`  ${s.padEnd(44)} ${n}`));

console.log("\nGrupos suspeitos de card testing:");
console.log(
  `  ${"POR".padEnd(7)} ${"IDENTIFICADOR".padEnd(38)} ${"TENT".padStart(4)} ` +
    `${"NEG".padStart(4)} ${"CARTOES".padStart(7)} ${"CPFS".padStart(5)}`
);
cl.forEach((c) =>
  console.log(
    `  ${c.agrupado_por.padEnd(7)} ${String(c.identificador).slice(0, 38).padEnd(38)} ` +
      `${String(c.tentativas).padStart(4)} ${String(c.negadas).padStart(4)} ` +
      `${String(c.cartoes_distintos).padStart(7)} ${String(c.cpfs_distintos).padStart(5)}`
  )
);
