// Executor das rotinas agendadas: roda uma rotina e acrescenta a saída num
// log com a data do dia. Substitui os antigos .bat + .vbs do Windows e
// funciona igual no cron (Linux/macOS) e no Agendador de Tarefas (Windows).
//
//     node src/rotinas/agendado.mjs vigia     # de hora em hora
//     node src/rotinas/agendado.mjs semanal   # toda segunda
//     node src/rotinas/agendado.mjs mensal    # dia 1 de cada mês
//
// Logs em saida/logs/<rotina>-AAAA-MM-DD.log. Nunca pede tecla nenhuma, então
// a tarefa agendada nunca fica pendurada. Veja docs/agendamento.md.
//
// O "vigia" é o vigia de cartões: olha as transações do último dia, bloqueia
// sozinho e-mail/CPF que usou 3+ cartões distintos e publica a blocklist no
// Worker validador. O --so-bloqueio impede que ele reescreva as listas de
// recuperação semanais com dados de um dia só.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, pastaDe } from "../lib/config.mjs";

const ROTINAS = {
  vigia:   ["src/recuperacao/clientes-travados.mjs", "1", "--bloquear", "--so-bloqueio"],
  semanal: ["src/rotinas/resumo-semanal.mjs"],
  mensal:  ["src/rotinas/resumo-mensal.mjs"],
};

const nome = process.argv[2];
if (!ROTINAS[nome]) {
  console.error(`uso: node src/rotinas/agendado.mjs <${Object.keys(ROTINAS).join("|")}>`);
  process.exit(1);
}

const hoje = new Date().toLocaleDateString("sv-SE"); // AAAA-MM-DD no fuso local
const log = pastaDe("logs", `${nome}-${hoje}.log`);
const out = fs.createWriteStream(log, { flags: "a" });
out.write(`\n======== ${new Date().toLocaleString("pt-BR")} ========\n`);

const p = spawn(process.execPath, ROTINAS[nome], {
  cwd: ROOT,
  env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
});
p.stdout.pipe(out, { end: false });
p.stderr.pipe(out, { end: false });
p.on("close", (codigo) => {
  if (codigo) out.write(`!! a rotina "${nome}" terminou com erro (código ${codigo}) -- veja acima\n`);
  out.end();
  // Repete na tela quando rodado na mão (o agendador ignora).
  if (process.stdout.isTTY) console.log(`log gravado em ${path.relative(ROOT, log)}`);
  process.exitCode = codigo || 0;
});
