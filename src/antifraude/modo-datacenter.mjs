/**
 * Mostra, em portugues, quem chegou no seu checkout e de que tipo de rede --
 * e liga ou desliga o bloqueio de datacenter.
 *
 *     npm run datacenter              # so mostra
 *     npm run datacenter -- ligar     # passa a bloquear datacenter
 *     npm run datacenter -- observar  # volta a so anotar
 *
 * Quem chama isto e o menu (npm start) ou npm run datacenter.
 * A classificacao (datacenter ou nao) vem pronta do Worker, para a regra nao
 * existir em dois lugares e sair de sincronia.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { VALIDADOR_DIR, urlValidador, headersStats } from "../lib/config.mjs";

const CONFIG = path.join(VALIDADOR_DIR, "wrangler.jsonc");
const API = urlValidador() + "/stats";

const acao = (process.argv[2] || "ver").toLowerCase();

function trocarModo(novo) {
  const s = fs.readFileSync(CONFIG, "utf8");
  const m = s.match(/"ASN_MODO"\s*:\s*"(\w+)"/);
  if (!m) {
    console.log('! nao achei "ASN_MODO" no wrangler.jsonc. Nada foi alterado.');
    process.exit(1);
  }
  if (m[1] === novo) {
    console.log(`Ja estava em "${novo}". Nada a fazer.`);
    return false;
  }
  fs.writeFileSync(CONFIG, s.replace(m[0], `"ASN_MODO": "${novo}"`), "utf8");
  console.log(`\nTrocado de "${m[1]}" para "${novo}". Publicando...\n`);
  execFileSync("npx", ["wrangler", "deploy"], { cwd: VALIDADOR_DIR, stdio: "inherit", shell: true });
  return true;
}

const r = await fetch(API, { headers: headersStats() }).then((x) => x.json());

console.log("");
console.log("============================================================");
console.log(" BLOQUEIO DE DATACENTER -- quem esta entrando no seu checkout");
console.log("============================================================");
console.log("");

const modo = r.modo_asn || "observar";
console.log(modo === "bloquear"
  ? "  COMO ESTA AGORA:  BLOQUEANDO quem vem de datacenter."
  : "  COMO ESTA AGORA:  SO OBSERVANDO. Ninguem e bloqueado por isso ainda.");
console.log("");

const redes = Array.isArray(r.redes) ? r.redes : [];
if (!redes.length) {
  console.log("  Ainda nao ha dado suficiente. Deixe rodando alguns dias.");
} else {
  console.log("  PROVEDOR DE INTERNET DE QUEM CHEGOU              DIAS  TIPO");
  console.log("  " + "-".repeat(70));
  for (const x of redes) {
    const nome = String(x.nome || "?").slice(0, 44).padEnd(46);
    const vezes = String(x.dias).padStart(5);
    const tipo = x.datacenter ? "DATACENTER  <-- seria bloqueado" : "internet normal";
    console.log(`  ${nome}${vezes}  ${tipo}`);
  }
}

const dc = redes.filter((x) => x.datacenter);
const normais = redes.filter((x) => !x.datacenter);
console.log("");
console.log(`  Resumo: ${normais.length} provedor(es) de internet normal, ` +
            `${dc.length} de datacenter.`);
console.log(`  Chamadas que bateram na regra hoje: ${r.REDE_HOSPEDAGEM || 0}`);
console.log("");
console.log("  O QUE ISSO QUER DIZER");
console.log("  Cliente de verdade entra pela operadora de casa ou pelo 4G do");
console.log("  celular. Datacenter e onde ficam servidores alugados: e de la");
console.log("  que sai robo de teste de cartao. Ataques de card testing costumam vir");
console.log("  de provedores como ColoCrossing, OVH, Hetzner ou DigitalOcean.");
console.log("");

if (acao === "ver") {
  if (modo === "bloquear") {
    console.log("  Para VOLTAR a so observar:  npm run datacenter -- observar");
  } else if (dc.length === 0) {
    console.log("  Nenhum datacenter apareceu ate agora. Pode ligar o bloqueio com");
    console.log("  tranquilidade -- nao ha cliente para perder.");
    console.log("  Para ligar:  npm run datacenter -- ligar");
  } else {
    console.log("  ANTES DE LIGAR: olhe a lista acima. Se algum nome marcado como");
    console.log("  DATACENTER parecer empresa de internet comum da sua regiao,");
    console.log("  pode ser cliente real: nao vale bloquear ainda.");
    console.log("  Para ligar:  npm run datacenter -- ligar");
  }
  console.log("");
} else if (acao === "ligar") {
  trocarModo("bloquear");
} else if (acao === "observar") {
  trocarModo("observar");
} else {
  console.log(`  ! nao conheco a opcao "${acao}". Use: ver, ligar ou observar.`);
}
