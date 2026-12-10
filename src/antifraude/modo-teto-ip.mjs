/**
 * Mostra quantas vezes o teto por IP agiria (ou agiu) e liga/desliga a trava.
 *
 *     npm run teto-ip                 # so mostra
 *     npm run teto-ip -- ligar     # passa a RECUSAR quem estourar o teto
 *     npm run teto-ip -- observar  # volta a so contar
 *
 * Quem chama isto e o menu (npm start) ou npm run teto-ip.
 *
 * O NOME DAS COISAS AQUI DENTRO AINDA FALA EM "CARTAO" -- de proposito.
 * A variavel do Worker se chama CARTAO_MODO e os contadores da KV se chamam
 * CARTAO_OBSERVADO e CARTAO_BLOQUEADO. Renomear obrigaria a mexer no Worker e
 * zeraria o historico da KV, com risco real e ganho nenhum. O que a regra faz
 * hoje esta escrito na tela, que e o que voce le.
 *
 * E O QUE ELA FAZ HOJE E: recusar quem passar de 10 tentativas de pagamento do
 * MESMO IP em uma hora. A regra do 3o cartao diferente morreu em 02/09/2026 --
 * o campo do cartao fica num iframe da VTEX e nosso JavaScript nao le. Quem
 * enxerga cartao e o vigia, pela API, depois do fato.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { VALIDADOR_DIR, urlValidador, headersStats } from "../lib/config.mjs";

const CONFIG = path.join(VALIDADOR_DIR, "wrangler.jsonc");
const API = urlValidador() + "/stats?dias=14";

const acao = (process.argv[2] || "ver").toLowerCase();

function trocarModo(novo) {
  const s = fs.readFileSync(CONFIG, "utf8");
  const m = s.match(/"CARTAO_MODO"\s*:\s*"(\w+)"/);
  if (!m) {
    console.log('! nao achei "CARTAO_MODO" no wrangler.jsonc. Nada foi alterado.');
    process.exit(1);
  }
  if (m[1] === novo) {
    console.log(`Ja estava em "${novo}". Nada a fazer.`);
    return;
  }
  fs.writeFileSync(CONFIG, s.replace(m[0], `"CARTAO_MODO": "${novo}"`), "utf8");
  console.log(`\nTrocado de "${m[1]}" para "${novo}". Publicando...\n`);
  execFileSync("npx", ["wrangler", "deploy"], {
    cwd: VALIDADOR_DIR, stdio: "inherit", shell: true,
  });
}

const r = await fetch(API, { headers: headersStats() }).then((x) => x.json());
const h = Array.isArray(r.historico) ? r.historico : [];
const modo = r.modo_cartao || "observar";

const soma = (k) => h.reduce((s, d) => s + (d[k] || 0), 0);
// CARTAO_IGNORADO e a tentativa real em que o numero do cartao nao pode ser
// lido (o iframe da VTEX). Em producao ele e a MAIORIA, nao a excecao. Sem
// somar ele aqui, esta tela dizia "ainda nao chegou nenhuma tentativa" com a
// rota funcionando -- o mesmo zero enganoso que escondeu o problema por nove
// dias. Ele conta para o teto por IP, entao pertence ao total.
const ign = soma("CARTAO_IGNORADO");
const ok = soma("CARTAO_OK") + ign;
const obs = soma("CARTAO_OBSERVADO");
const blo = soma("CARTAO_BLOQUEADO");
const agiria = obs + blo;
const total = ok + agiria;

console.log("");
console.log("============================================================");
console.log(" TETO POR IP -- recusar acima de 10 tentativas por hora");
console.log("============================================================");
console.log("");
console.log(modo === "bloquear"
  ? "  COMO ESTA AGORA:  RECUSANDO acima de 10 tentativas do mesmo IP em 1h."
  : "  COMO ESTA AGORA:  SO CONTANDO. Ninguem e recusado por isso ainda.");
console.log("");
console.log("  (a regra do 3o cartao diferente nao vale mais: o campo do");
console.log("   cartao fica num iframe da VTEX e nao da para ler. Quem ve");
console.log("   cartao e o vigia, pela API, ate uma hora depois.)");
console.log("");

if (!total) {
  console.log("  Ainda nao chegou nenhuma tentativa de pagamento.");
  console.log("  Confira se o trecho ja foi colado no checkout da VTEX.");
} else {
  console.log("  Nos ultimos 14 dias:");
  console.log(`    ${String(total).padStart(5)}  tentativas de pagamento vistas`);
  console.log(`    ${String(ok).padStart(5)}  seguiram normalmente`);
  console.log(`    ${String(agiria).padStart(5)}  ${modo === "bloquear"
    ? "foram recusadas pela regra"
    : "TERIAM sido recusadas (nao foram)"}`);
  console.log("");
  console.log("  Dia a dia:");
  for (const d of h) {
    const a = (d.CARTAO_OBSERVADO || 0) + (d.CARTAO_BLOQUEADO || 0);
    const o = (d.CARTAO_OK || 0) + (d.CARTAO_IGNORADO || 0);
    if (!a && !o) continue;
    console.log(`    ${d.dia}   ${String(o).padStart(4)} normais   ` +
      `${String(a).padStart(3)} na regra${a ? "  <--" : ""}`);
  }
}

console.log("");
console.log("  O QUE A REGRA FAZ");
console.log("  Recusa quem passar de 10 tentativas de pagamento vindas do");
console.log("  MESMO IP em uma hora. Nada mais que isso.");
console.log("");
console.log("  Por que 10, um numero folgado: familia dividindo a casa,");
console.log("  escritorio com varios compradores e operadora com CGNAT (varios");
console.log("  clientes atras de um IP so) sao normais no Brasil. Teto apertado");
console.log("  aqui derruba cliente real -- e venda perdida nao reclama.");
console.log("");
console.log("  O QUE ELA NAO FAZ");
console.log("  Nao olha cartao. A regra do 3o cartao diferente morreu em");
console.log("  02/09/2026: o campo fica num iframe da VTEX e nao da para ler.");
console.log("  Quem enxerga cartao e o vigia, pela API, ate uma hora depois --");
console.log("  e ele bloqueia o e-mail e o CPF, nunca o cartao.");
console.log("");

if (acao === "ver") {
  if (modo === "bloquear") {
    console.log("  Para VOLTAR a so contar:  npm run teto-ip -- observar");
  } else if (!total) {
    console.log("  Sem dado ainda. Nao ligue antes de ver tentativas aparecendo aqui.");
  } else if (agiria === 0) {
    console.log("  A regra nao pegaria ninguem ate agora. Pode ligar sem risco:");
    console.log("  nenhum cliente seria afetado.");
    console.log("  Para ligar:  npm run teto-ip -- ligar");
  } else {
    console.log(`  ANTES DE LIGAR: ${agiria} tentativa(s) cairiam na regra. Vale conferir`);
    console.log("  no fraude-descartada.csv e no para-olhar.csv se batem com fraude");
    console.log("  ou se ha cliente real no meio.");
    console.log("  Para ligar:  npm run teto-ip -- ligar");
  }
  console.log("");
} else if (acao === "ligar") {
  trocarModo("bloquear");
} else if (acao === "observar") {
  trocarModo("observar");
} else {
  console.log(`  ! nao conheco a opcao "${acao}". Use: ver, ligar ou observar.`);
}
