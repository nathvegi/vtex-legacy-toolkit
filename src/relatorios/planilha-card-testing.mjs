/**
 * Monta Card_Testing_VTEX.xlsx a partir do vtex_dados.json.
 * Uso:  npm run card-testing  &&  npm run card-testing:planilha
 */

import ExcelJS from "exceljs";
import fs from "node:fs/promises";
import { pastaDe, cfg, LOJA_NOME } from "../lib/config.mjs";

const d = JSON.parse(await fs.readFile(pastaDe("vtex-export-oms", "vtex_dados.json"), "utf8"));  // entrada: saida do vtex_export_oms

const AZUL = "FF1F3864";
const AZUL_CLARO = "FFD9E2F3";
const VERMELHO = "FFFFC7CE";
const VERMELHO_TXT = "FF9C0006";
const CINZA = "FFF2F2F2";

const wb = new ExcelJS.Workbook();
wb.creator = "vtex-legacy-toolkit";
wb.created = new Date();

const BRL = '"R$" #,##0.00';
const ehMoeda = (c) => /valor/i.test(c);

// Cabecalho legivel: "outros_negados_mesmo_cpf" -> "Outros negados mesmo cpf"
const titulo = (c) => {
  const t = c.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function montarAba(nome, dados, opcoes = {}) {
  const ws = wb.addWorksheet(nome, {
    views: [{ state: "frozen", ySplit: 1 }],
    properties: { defaultRowHeight: 16 },
  });
  if (!dados?.length) {
    ws.getCell("A1").value = "Nenhum registro";
    return ws;
  }

  const cols = Object.keys(dados[0]);
  ws.columns = cols.map((c) => ({
    header: titulo(c),
    key: c,
    // Largura pelo maior conteudo, com teto: IDs de 32 chars estouram a tela
    width: Math.min(
      34,
      Math.max(10, titulo(c).length + 2, ...dados.map((l) => String(l[c] ?? "").length + 2))
    ),
  }));

  dados.forEach((l) => ws.addRow(l));

  const cab = ws.getRow(1);
  cab.height = 34;
  cab.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
  cab.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } };
  cab.alignment = { vertical: "middle", horizontal: "center", wrapText: true };

  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };

  const borda = { style: "thin", color: { argb: "FFD0D0D0" } };
  for (let r = 1; r <= dados.length + 1; r++) {
    const linha = ws.getRow(r);
    for (let c = 1; c <= cols.length; c++) {
      const cel = linha.getCell(c);
      cel.border = { top: borda, left: borda, bottom: borda, right: borda };
      if (r === 1) continue;
      cel.font = { size: 10 };
      cel.alignment = { vertical: "top" };
      if (r % 2 === 0) {
        cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: CINZA } };
      }
      const nomeCol = cols[c - 1];
      if (ehMoeda(nomeCol)) cel.numFmt = BRL;
      // Destaques de risco
      if (opcoes.realceSim?.test(nomeCol) && cel.value === "SIM") {
        cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERMELHO } };
        cel.font = { size: 10, bold: true, color: { argb: VERMELHO_TXT } };
      }
      if (opcoes.realceNum?.test(nomeCol) && Number(cel.value) >= (opcoes.limite ?? 3)) {
        cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERMELHO } };
        cel.font = { size: 10, bold: true, color: { argb: VERMELHO_TXT } };
      }
    }
  }
  return ws;
}

// ---------- Aba 1: Resumo ----------
const rs = wb.addWorksheet("Resumo");
rs.getColumn(1).width = 52;
rs.getColumn(2).width = 16;

// Formata em UTC: converter para o fuso local jogaria 01/07 00:00Z para 30/06
const fmtData = (s) => s.slice(0, 10).split("-").reverse().join("/");
const neg = d.suspeitos;
const valorNeg = neg.reduce((s, l) => s + Number(l.valor_tentado || 0), 0);
const cartoes = new Set(neg.map((l) => `${l.cartao_bin}${l.cartao_finais}`)).size;
const descart = neg.filter((l) => l.email_dominio_descartavel === "SIM").length;
const viaAds = neg.filter((l) => l.origem_trafego).length;
const total = Object.values(d.resumo).reduce((a, b) => a + b, 0);

rs.mergeCells("A1:B1");
rs.getCell("A1").value = `VTEX ${cfg("VTEX_ACCOUNT", LOJA_NOME)} — Pedidos negados e card testing`;
rs.getCell("A1").font = { size: 15, bold: true, color: { argb: AZUL } };
rs.getRow(1).height = 26;
rs.getCell("A2").value = `Periodo analisado: ${fmtData(d.periodo.de)} a ${fmtData(d.periodo.ate)}`;
rs.getCell("A3").value = `Fonte: API VTEX (OMS + Payments) — gerado em ${new Date().toLocaleString("pt-BR")}`;
rs.getCell("A2").font = { italic: true, size: 10 };
rs.getCell("A3").font = { italic: true, size: 10 };

let r = 5;
const secao = (t) => {
  const cel = rs.getCell(`A${r}`);
  cel.value = t;
  rs.getCell(`B${r}`).value = "";
  ["A", "B"].forEach((c) => {
    const x = rs.getCell(`${c}${r}`);
    x.font = { bold: true, color: { argb: "FFFFFFFF" } };
    x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } };
  });
  r++;
};
const item = (rotulo, valor, destaque = false, moeda = false) => {
  rs.getCell(`A${r}`).value = rotulo;
  const b = rs.getCell(`B${r}`);
  b.value = valor;
  b.alignment = { horizontal: "right" };
  b.font = { bold: true };
  if (moeda) b.numFmt = BRL;
  if (destaque) {
    ["A", "B"].forEach((c) => {
      const x = rs.getCell(`${c}${r}`);
      x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERMELHO } };
      x.font = { bold: true, color: { argb: VERMELHO_TXT } };
    });
  }
  r++;
};

secao("SITUACAO REAL DO PEDIDO");
Object.entries(d.resumo)
  .sort((a, b) => b[1] - a[1])
  .forEach(([s, n]) => item(s, n, /negado/i.test(s)));
item("TOTAL DE PEDIDOS NO PERIODO", total);

r++;
secao("INDICADORES DE CARD TESTING");
item("Pedidos com pagamento negado", neg.length, true);
item("Valor total tentado", valorNeg, false, true);
item("Cartoes distintos usados nas recusas", cartoes);
item("Recusas com e-mail de dominio descartavel", descart);
item("Recusas que entraram por anuncio pago", viaAds);
item("Grupos suspeitos identificados", d.grupos.length);

r++;
secao("COMO LER ESTA PLANILHA");
[
  ["Pedidos negados", "Um pedido por linha. Cada coluna 'Outros negados mesmo X' conta quantas OUTRAS recusas repetem aquele mesmo dado."],
  ["Grupos suspeitos", "Agrupamentos com 2+ cartoes distintos e 80%+ de recusa."],
  ["Todos os pedidos", "Exportacao completa do periodo, para conferencia."],
].forEach(([a, b]) => {
  rs.getCell(`A${r}`).value = a;
  rs.getCell(`A${r}`).font = { bold: true };
  rs.getCell(`B${r}`).value = b;
  rs.getCell(`B${r}`).alignment = { wrapText: true, vertical: "top" };
  rs.getRow(r).height = 42;
  r++;
});
rs.getColumn(2).width = 70;

// ---------- Demais abas ----------
montarAba("Pedidos negados", d.suspeitos, {
  realceSim: /descartavel/i,
  realceNum: /cartoes_distintos/i,
  limite: 3,
});
montarAba("Grupos suspeitos", d.grupos, { realceNum: /cartoes_distintos/i, limite: 3 });
montarAba("Todos os pedidos", d.pedidos);

await wb.xlsx.writeFile(pastaDe("gerar-xlsx", "Card_Testing_VTEX.xlsx"));
console.log("OK -> Card_Testing_VTEX.xlsx");
console.log(
  `Abas: Resumo | Pedidos negados (${d.suspeitos.length}) | ` +
    `Grupos suspeitos (${d.grupos.length}) | Todos os pedidos (${d.pedidos.length})`
);
