// Configuração compartilhada por todos os scripts Node do toolkit.
//
// Lê o arquivo .env da RAIZ do projeto (sem dependência externa: os scripts
// rodam com `node arquivo.mjs` sem precisar de npm install). Variáveis já
// definidas no ambiente (ex.: no cron ou no CI) têm prioridade sobre o .env.
//
// Este módulo NÃO exige credencial da VTEX: scripts que só leem o Worker ou
// arquivos locais (painel, planilha) importam daqui. Quem fala com a API da
// VTEX importa de ./env.mjs, que exige as três credenciais.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Raiz do projeto (a pasta que contém package.json). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function leEnv() {
  const env = {};
  const arq = path.join(ROOT, ".env");
  if (fs.existsSync(arq)) {
    for (const linha of fs.readFileSync(arq, "utf8").split(/\r?\n/)) {
      const m = linha.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  // O ambiente do processo vence o arquivo.
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && v !== "") env[k] = v;
  return env;
}

export const ENV = leEnv();

/** Valor de configuração opcional, com padrão. */
export function cfg(chave, padrao = "") {
  return ENV[chave] !== undefined && ENV[chave] !== "" ? ENV[chave] : padrao;
}

/** Valor obrigatório: encerra com mensagem clara se faltar. */
export function exige(chave, dica = "") {
  const v = cfg(chave);
  if (!v) {
    console.error(`\n[config] ${chave} não está definido no .env (${path.join(ROOT, ".env")}).` +
      (dica ? `\n         ${dica}` : "") + `\n         Veja .env.example.\n`);
    process.exit(1);
  }
  return v;
}

/** URL base do Worker validador (sem barra no fim). */
export function urlValidador() {
  return exige("VALIDADOR_URL",
    "Publique o Worker de workers/validador e cole a URL dele aqui.").replace(/\/+$/, "");
}

/** Pasta de configuração local (listas de liberados, contas de teste...). */
export const CONFIG = path.join(ROOT, "config");

/** Pasta do Worker validador (bloquear.mjs, wrangler.jsonc, blocklists). */
export const VALIDADOR_DIR = path.join(ROOT, "workers", "validador");

/** Pasta onde TODO arquivo gerado cai: CSV, JSON, planilha, log.
 *  Contém dado pessoal de cliente: está no .gitignore e nunca vai para o git. */
export const SAIDA = path.join(ROOT, "saida");

/** Caminho de um arquivo gerado, dentro de saida/<script>/.
 *  Uma pasta por script: quem olha saida/ sabe de onde veio cada arquivo.
 *  Script que LÊ a saída de outro passa a pasta do OUTRO, não a sua. */
export function pastaDe(script, nome) {
  const dir = path.join(SAIDA, script);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, nome);
}

/** Lê um JSON de config/, caindo no .example.json se o real não existir. */
export function leConfigJson(nome, padrao = {}) {
  for (const n of [nome, nome.replace(/\.json$/, ".example.json")]) {
    const arq = path.join(CONFIG, n);
    if (fs.existsSync(arq)) {
      try { return JSON.parse(fs.readFileSync(arq, "utf8")); }
      catch (e) { console.error(`[config] ${arq} não é JSON válido: ${e.message}`); }
    }
  }
  return padrao;
}

/** Nome da loja e assinatura usados em textos (e-mails de recuperação, relatórios). */
export const LOJA_NOME = cfg("LOJA_NOME", "Minha Loja");
export const LOJA_URL = cfg("LOJA_URL", "").replace(/\/+$/, "");
export const ASSINATURA = cfg("ASSINATURA", `Equipe ${LOJA_NOME}`);

/** Header para ler o /stats do validador, se você protegeu o endpoint com
 *  STATS_TOKEN no Worker (opcional). Sem token configurado, vai vazio. */
export function headersStats() {
  const t = cfg("VALIDADOR_STATS_TOKEN");
  return t ? { Authorization: `Bearer ${t}` } : {};
}
