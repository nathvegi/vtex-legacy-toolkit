#!/usr/bin/env node
// Menu interativo do vtex-legacy-toolkit:   npm start
//
// Substitui os antigos executáveis .bat do Windows por um único menu que
// funciona igual no Windows, macOS e Linux. Cada opção só chama um script
// que também pode ser rodado direto (veja "scripts" no package.json): o menu
// é conveniência, não uma camada a mais de lógica.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, SAIDA, VALIDADOR_DIR, cfg } from "./lib/config.mjs";

const PYTHON = cfg("PYTHON", process.platform === "win32" ? "python" : "python3");
const rl = createInterface({ input: stdin, output: stdout });

// ------------------------------------------------------------------ helpers

/** Roda um comando mostrando a saída na tela. Devolve o código de saída. */
function rodar(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd || ROOT,
    stdio: "inherit",
    shell: opts.shell ?? false,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
  });
  if (r.error) console.log(`\n!! não consegui iniciar "${cmd}": ${r.error.message}`);
  return r.status ?? 1;
}
const node = (script, ...args) => rodar(process.execPath, [script, ...args]);
const python = (script, ...args) => rodar(PYTHON, [script, ...args]);
const wrangler = (...args) => rodar("npx", ["wrangler", ...args], { cwd: VALIDADOR_DIR, shell: true });

async function pergunta(texto) { return (await rl.question(texto)).trim(); }
async function pausa() { await rl.question("\n  Enter para voltar ao menu..."); }

async function datas() {
  console.log("  Datas no formato AAAA-MM-DD (ex.: 2026-09-01 até 2026-09-30).");
  const de = await pergunta("  Data inicial: ");
  const ate = de && (await pergunta("  Data final:   "));
  const ok = /^\d{4}-\d{2}-\d{2}$/;
  if (!ok.test(de || "") || !ok.test(ate || "")) { console.log("  Cancelado: data inválida."); return null; }
  return [de, ate];
}

/** Abre uma pasta ou arquivo no programa padrão do sistema. */
function abrir(alvo) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", alvo]]
    : process.platform === "darwin" ? ["open", [alvo]] : ["xdg-open", [alvo]];
  spawnSync(cmd, args, { stdio: "ignore" });
}

function titulo(t, sub = "") {
  console.log("\n  " + "=".repeat(60));
  console.log("   " + t);
  if (sub) for (const l of sub.split("\n")) console.log("   " + l);
  console.log("  " + "=".repeat(60) + "\n");
}

// -------------------------------------------------------------------- ações

const ACOES = [
  { grupo: "ROTINA (o agendamento faz sozinho; aqui é para rodar na mão)" },
  {
    nome: "Clientes para recuperar (carrinho abandonado, sem bots)",
    async fn() {
      titulo("CLIENTES PARA RECUPERAR", "Quem montou carrinho nos últimos 7 dias, não comprou e NÃO é bot.\nFeche o clientes-para-ajudar.csv no Excel antes (o Windows trava a gravação).");
      const dias = (await pergunta("  Quantos dias olhar? [7]: ")) || "7";
      if (node("src/recuperacao/clientes-travados.mjs", dias) === 0) {
        const msgs = path.join(SAIDA, "clientes-travados", "mensagens-para-enviar.txt");
        console.log(`\n  Mensagens prontas em: ${path.relative(ROOT, msgs)}`);
        if (/^s/i.test(await pergunta("  Abrir agora? [s/N]: "))) abrir(msgs);
      }
    },
  },
  {
    nome: "Domínio de e-mail de ataque novo?",
    fn: () => { titulo("DOMÍNIO DE ATAQUE NOVO", "Olha os pedidos negados e avisa se apareceu domínio descartável\nque o validador ainda não pega."); python("python/vigia-dominios.py"); },
  },
  {
    nome: "Taxa de recusa mês a mês",
    async fn() {
      titulo("TAXA DE RECUSA", "Faixa normal de e-commerce: 10% a 15%. <<< acima de 15%, <<<! a partir de 30%.");
      const ano = (await pergunta(`  Ano [${new Date().getFullYear()}]: `)) || String(new Date().getFullYear());
      python("python/mapa-mensal.py", ano);
    },
  },
  { nome: "Abrir a pasta de resultados (saida/)", fn: () => { fs.mkdirSync(SAIDA, { recursive: true }); abrir(SAIDA); } },

  { grupo: "QUANDO ACONTECER ALGO" },
  {
    nome: "Investigar cliente que não conseguiu comprar",
    async fn() {
      titulo("INVESTIGAR CLIENTE", "Perfil, etapa do checkout, carrinho e pedidos dos últimos 3 dias.\nAceita CPF (só números), e-mail ou NOME -- buscar pelo nome acha o\ncadastro com e-mail digitado errado, a causa mais comum.");
      const alvo = await pergunta("  Cliente (CPF, e-mail ou nome): ");
      if (alvo) node("src/recuperacao/investiga-cliente.mjs", alvo);
    },
  },
  {
    nome: "Bloquear ou liberar e-mail / CPF",
    async fn() {
      titulo("BLOQUEAR OU LIBERAR", "1 bloquear e-mail   2 bloquear CPF   3 liberar e-mail\n4 liberar CPF (número ou código de 8 caracteres)   5 ver lista");
      const op = await pergunta("  Opção: ");
      const bl = (...a) => rodar(process.execPath, ["bloquear.mjs", ...a], { cwd: VALIDADOR_DIR });
      let r;
      if (op === "5") { bl("lista"); return; }
      if (op === "1" || op === "2") {
        const tipo = op === "1" ? "email" : "cpf";
        const v = await pergunta(`  ${tipo === "email" ? "E-mail" : "CPF"} a bloquear: `);
        if (!v) return;
        const nota = await pergunta("  Anotação (quem é / por quê): ");
        r = bl(tipo, v, nota);
      } else if (op === "3") {
        const v = await pergunta("  E-mail a liberar: "); if (!v) return;
        r = bl("remover", "email", v);
      } else if (op === "4") {
        bl("lista");
        const v = await pergunta("\n  CPF ou código da lista: "); if (!v) return;
        r = bl("remover", /^[\d.\-]+$/.test(v) && v.replace(/\D/g, "").length === 11 ? "cpf" : "hash", v);
      } else return;
      if (r === 2) { console.log("\n  Nada foi alterado. Confira o que digitou."); return; }
      if (r !== 0) return;
      console.log("\n  Publicando no Worker (KV)...");
      if (wrangler("kv", "key", "put", "--binding=CACHE", "blocklist-emails", "--path", "blocklist-emails.json", "--remote") === 0 &&
          wrangler("kv", "key", "put", "--binding=CACHE", "blocklist-cpfs", "--path", "blocklist-cpfs.json", "--remote") === 0) {
        console.log("\n  Pronto, já vale no checkout.");
      } else console.log("\n  !! A lista foi gravada no disco mas NÃO subiu. Rode de novo.");
    },
  },
  {
    nome: "Bloquear domínio de e-mail novo (permanente)",
    async fn() {
      titulo("BLOQUEAR DOMÍNIO NOVO", "Acrescente o domínio em DOMINIOS_DESCARTAVEIS no arquivo:\n  workers/validador/validador-core.mjs\n(Para bloqueio imediato sem deploy, use o comando que o vigia de domínios imprime.)");
      if (/^s/i.test(await pergunta("  Abrir o arquivo agora? [s/N]: "))) abrir(path.join(VALIDADOR_DIR, "validador-core.mjs"));
      if (!/^s/i.test(await pergunta("  Editou e salvou? Publicar agora? [s/N]: "))) { console.log("  Cancelado."); return; }
      if (wrangler("deploy") !== 0) { console.log("\n  !! O deploy falhou. Nada mudou no ar."); return; }
      const dom = await pergunta("  Qual domínio acrescentou? (limpa o cache dele; Enter pula): ");
      if (dom) wrangler("kv", "key", "delete", "--binding=CACHE", `dom:${dom}`, "--remote");
    },
  },

  { grupo: "DEFESAS DO CHECKOUT (Worker validador)" },
  { nome: "Painel das defesas (só lê)", fn: () => node("src/antifraude/painel.mjs") },
  {
    nome: "Teto de tentativas por IP: ver / ligar / observar",
    async fn() {
      node("src/antifraude/modo-teto-ip.mjs");
      const op = await pergunta("\n  1 LIGAR (recusa)   2 só observar   Enter volta: ");
      if (op === "1") node("src/antifraude/modo-teto-ip.mjs", "ligar");
      if (op === "2") node("src/antifraude/modo-teto-ip.mjs", "observar");
    },
  },
  {
    nome: "Bloqueio de datacenter: ver / ligar / observar",
    async fn() {
      node("src/antifraude/modo-datacenter.mjs");
      const op = await pergunta("\n  1 LIGAR (recusa)   2 só observar   Enter volta: ");
      if (op === "1") node("src/antifraude/modo-datacenter.mjs", "ligar");
      if (op === "2") node("src/antifraude/modo-datacenter.mjs", "observar");
    },
  },
  {
    nome: "Vigia de cartões: rodar agora / ver log de hoje",
    async fn() {
      titulo("VIGIA DE CARTÕES", "Bloqueia sozinho e-mail/CPF com 3+ cartões distintos no último dia\ne publica no Worker. Para rodar de hora em hora, veja docs/agendamento.md.");
      const op = await pergunta("  1 rodar agora   2 abrir log de hoje   Enter volta: ");
      if (op === "1") node("src/recuperacao/clientes-travados.mjs", "1", "--bloquear", "--so-bloqueio");
      if (op === "2") {
        const log = path.join(SAIDA, "logs", `vigia-${new Date().toLocaleDateString("sv-SE")}.log`);
        if (fs.existsSync(log)) abrir(log); else console.log("  Ainda não há log de hoje (não rodou ou não está agendado).");
      }
    },
  },
  {
    nome: "Gerar o checkout6-custom.js para colar na VTEX",
    fn: () => node("checkout/gerar-producao.mjs"),
  },

  { grupo: "INVESTIGAÇÃO E RELATÓRIOS" },
  {
    nome: "Investigar período suspeito (quem está por trás dos negados)",
    async fn() {
      titulo("INVESTIGAR PERÍODO", "E-mail, CPF, IP, aparelho e BIN de cada pedido negado.\nMuitos pedidos no mesmo IP/aparelho, ou muitos BINs diferentes = bot.");
      const d = await datas(); if (!d) return;
      if (python("python/extrai-infra.py", ...d) === 0) console.log(`\n  Resultado: saida/extrai-infra/infra-${d[0]}-a-${d[1]}.csv`);
    },
  },
  {
    nome: "Análise profunda de card testing (planilha Excel)",
    async fn() {
      titulo("ANÁLISE PROFUNDA", "33 informações por pedido, motivo real da recusa, grupos suspeitos.\nLENTO (3 consultas por pedido): use num período curto.");
      const d = await datas(); if (!d) return;
      if (node("src/relatorios/export-card-testing.mjs", ...d) !== 0) return;
      if (node("src/relatorios/planilha-card-testing.mjs") === 0) console.log("\n  Planilha: saida/gerar-xlsx/Card_Testing_VTEX.xlsx");
      else console.log("\n  !! Dados coletados, mas a planilha não foi gravada. Ela está aberta no Excel?");
    },
  },
  {
    nome: "Vendas no cartão por mês (para onboarding de antifraude)",
    async fn() {
      const de = await pergunta("  Mês inicial (AAAA-MM): "); const ate = de && (await pergunta("  Mês final   (AAAA-MM): "));
      if (de && ate) python("python/vendas-cartao.py", de, ate);
    },
  },
  {
    nome: "Calibrar o corte de cartões distintos (falsos positivos)",
    async fn() {
      const dias = (await pergunta("  Quantos dias? [90]: ")) || "90";
      python("python/afere-limite-cartoes.py", dias);
    },
  },

];

// ------------------------------------------------------------------- laço

const opcoes = ACOES.filter((a) => !a.grupo);
for (;;) {
  console.log("\n  vtex-legacy-toolkit" + (cfg("VTEX_ACCOUNT") ? `  ·  loja ${cfg("VTEX_ACCOUNT")}` : ""));
  let n = 0;
  for (const a of ACOES) {
    if (a.grupo) console.log(`\n  ${a.grupo}`);
    else console.log(`   ${String(++n).padStart(2)}  ${a.nome}`);
  }
  console.log("\n    0  Sair");
  const op = await pergunta("\n  Número e Enter: ");
  if (op === "0" || op.toLowerCase() === "q") break;
  const acao = opcoes[Number(op) - 1];
  if (!acao) continue;
  try { await acao.fn(); } catch (e) { console.log(`\n!! ${e.message}`); }
  await pausa();
}
rl.close();
