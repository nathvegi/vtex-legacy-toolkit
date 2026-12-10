/**
 * O /stats do Worker em portugues.
 *
 *     node painel.mjs
 *
 * O endereco devolve JSON cru, com nomes como CARTAO_IGNORADO e REDE_HOSPEDAGEM
 * que so fazem sentido para quem escreveu o Worker. Aqui vira frase.
 *
 * Chamado pelo menu (npm start) ou por npm run painel.
 */
import { urlValidador, headersStats } from "../lib/config.mjs";
const URL = urlValidador() + "/stats";

const n = (x) => Number(x || 0);
const linha = (c = "-") => console.log(c.repeat(66));

// Os nomes internos falam em CARTAO porque a regra nasceu assim. Ela hoje conta
// TENTATIVAS DE PAGAMENTO POR IP -- o campo do cartao ficou ilegivel num iframe
// da VTEX em 02/09/2026. Renomear obrigaria a mexer no Worker e zeraria o
// historico da KV, com risco real e ganho nenhum. Traduzimos na saida.
const ROTULOS = {
  VALIDO: "passaram limpo",
  TYPO: "erro de digitacao, com correcao oferecida",
  INVALIDO: "recusados (dominio descartavel, sem MX, timestamp)",
  BLOQUEADO: "recusados por estarem na blocklist de e-mail ou CPF",
  SUSPEITO: "marcados como suspeitos, mas passaram",
  ERRO: "falhas do proprio validador (passaram por seguranca)",
};

async function main() {
  let d;
  try {
    const r = await fetch(URL, { headers: headersStats(), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    d = await r.json();
  } catch (e) {
    console.log(`\nNao consegui falar com o Worker: ${e.message}`);
    console.log("O validador pode estar fora do ar -- confira em:");
    console.log(`  ${URL}\n`);
    process.exit(1);
  }

  console.log(`\nPAINEL DAS DEFESAS  --  ${d.dia}`);
  linha("=");

  // --- 1. os quatro interruptores ------------------------------------------
  console.log("\nO QUE ESTA LIGADO");
  const modo = (v) => (v === "bloquear" ? "BLOQUEANDO" : "so observando");
  console.log(`  validador de e-mail        BLOQUEANDO      sempre ativo`);
  console.log(`  bloqueio de datacenter     ${modo(d.modo_asn).padEnd(15)} ASN_MODO`);
  console.log(`  teto de tentativas por IP  ${modo(d.modo_cartao).padEnd(15)} CARTAO_MODO`);
  console.log(`  vigia de cartoes           de hora em hora  (roda fora do Worker)`);

  if (d.modo_asn !== "bloquear" || d.modo_cartao !== "bloquear") {
    console.log("\n  Alguma esta so observando: conta e nao recusa ninguem.");
    console.log("  Para ligar:  npm run datacenter -- ligar");
    console.log("               npm run teto-ip -- ligar");
  }

  // --- 2. o dia de hoje ----------------------------------------------------
  const total = Object.keys(ROTULOS).reduce((s, k) => s + n(d[k]), 0);
  console.log(`\nE-MAILS CONFERIDOS HOJE: ${total}`);
  linha();
  if (!total) {
    console.log("  Nenhum ainda. Numero baixo de manha e normal.");
  } else {
    for (const [chave, texto] of Object.entries(ROTULOS)) {
      const v = n(d[chave]);
      if (v) console.log(`  ${String(v).padStart(5)}  ${texto}`);
    }
  }

  const barrados = n(d.INVALIDO) + n(d.BLOQUEADO) + n(d.TYPO);
  if (barrados) {
    console.log(`\n  ${barrados} nao passaram da primeira tela do checkout.`);
  }

  // --- 3. tentativas de pagamento ------------------------------------------
  const tent = n(d.CARTAO_OK) + n(d.CARTAO_OBSERVADO) + n(d.CARTAO_BLOQUEADO)
    + n(d.CARTAO_IGNORADO);
  console.log(`\nTENTATIVAS DE PAGAMENTO HOJE: ${tent}`);
  linha();
  if (!tent) {
    console.log("  Nenhuma ainda.");
  } else {
    if (n(d.CARTAO_OK)) console.log(`  ${String(n(d.CARTAO_OK)).padStart(5)}  dentro do teto`);
    if (n(d.CARTAO_IGNORADO)) {
      console.log(`  ${String(n(d.CARTAO_IGNORADO)).padStart(5)}  cartao ilegivel (iframe da VTEX) -- so contam para o teto por IP`);
    }
    if (n(d.CARTAO_OBSERVADO)) {
      console.log(`  ${String(n(d.CARTAO_OBSERVADO)).padStart(5)}  ESTOURARAM o teto e passaram (modo observar)`);
    }
    if (n(d.CARTAO_BLOQUEADO)) {
      console.log(`  ${String(n(d.CARTAO_BLOQUEADO)).padStart(5)}  RECUSADAS por estourar o teto de 10 por IP em 1h`);
    }
  }

  // --- 4. de onde vem o trafego --------------------------------------------
  const redes = d.redes || [];
  const dc = redes.filter((r) => r.datacenter);
  console.log(`\nDE ONDE VEM QUEM CHEGA NO CHECKOUT`);
  linha();
  console.log(`  ${redes.length} provedor(es) de internet normal`);
  console.log(`  ${dc.length} de datacenter${dc.length ? "  <<< OLHAR" : ""}`);
  if (n(d.REDE_HOSPEDAGEM)) {
    console.log(`  ${n(d.REDE_HOSPEDAGEM)} chamada(s) de datacenter bateram na regra hoje`);
  }
  if (dc.length) {
    console.log("\n  Datacenter e onde ficam servidores alugados -- e de la que sai");
    console.log("  robo de teste de cartao. Cliente entra pela operadora de casa");
    console.log("  ou pelo 4G. Os que apareceram:");
    for (const r of dc.slice(0, 8)) {
      console.log(`     ${r.nome} (ASN ${r.asn}), ultimo em ${r.ultimo}`);
    }
  }

  // --- 5. os ultimos dias ---------------------------------------------------
  const hist = (d.historico || []).slice(-7);
  if (hist.length > 1) {
    console.log(`\nULTIMOS DIAS`);
    linha();
    console.log("  dia          conferidos  barrados  pagamentos");
    for (const h of hist) {
      const conf = Object.keys(ROTULOS).reduce((s, k) => s + n(h[k]), 0);
      const barr = n(h.INVALIDO) + n(h.BLOQUEADO) + n(h.TYPO);
      const pag = n(h.CARTAO_OK) + n(h.CARTAO_OBSERVADO) + n(h.CARTAO_BLOQUEADO)
        + n(h.CARTAO_IGNORADO);
      console.log(`  ${h.dia}   ${String(conf).padStart(9)} ${String(barr).padStart(9)} ${String(pag).padStart(11)}`);
    }
  }

  // --- 6. o que fazer -------------------------------------------------------
  console.log("\nO QUE OLHAR");
  linha();
  if (n(d.CARTAO_BLOQUEADO) > 3) {
    console.log("  O teto por IP recusou varias vezes hoje. Se a loja nao esta");
    console.log("  sob ataque, ele pode estar apertado: confira quem foi antes");
    console.log("  de deixar assim -- venda perdida nao reclama.");
  } else if (dc.length) {
    console.log("  Apareceu datacenter. Com o ASN_MODO em bloquear, ja foram");
    console.log("  recusados. Vale ver no vigia de cartoes se tentaram pagar.");
  } else {
    console.log("  Nada fora do normal. Nenhum cliente foi barrado por engano.");
  }
  console.log("");
}

main();
