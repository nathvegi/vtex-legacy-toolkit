// Monta o checkout6-custom.js pronto para colar na VTEX, a partir dos fontes
// comentados em checkout/fonte/.
//
//     npm run checkout:build                  (todos os blocos)
//     npm run checkout:build -- validar-email.js aviso-intervalo.js
//
// O QUE FAZ
//   1. Troca o marcador __VALIDADOR_URL__ pela URL do seu Worker validador
//      (VALIDADOR_URL no .env).
//   2. Tira os comentarios. O checkout6-custom.js e servido publicamente:
//      qualquer cliente (ou fraudador) abre e le. O codigo nao tem segredo; os
//      comentarios contam o raciocinio da defesa, que nao precisa ir junto.
//   3. Grava cada bloco em checkout/publico/<nome>.js e todos juntos em
//      checkout/publico/checkout6-custom.js.
//
// Rode SEMPRE que mexer num fonte, antes de colar na VTEX.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { urlValidador } from '../src/lib/config.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const FONTE = join(AQUI, 'fonte');
const PUBLICO = join(AQUI, 'publico');

// Cada bloco, com o titulo que fica na unica linha de comentario da versao
// publica -- serve para separar um bloco do outro dentro do arquivo final.
// A ordem aqui e a ordem no checkout6-custom.js.
const SCRIPTS = {
  'validar-email.js':      'validacao de e-mail no checkout',
  'aviso-intervalo.js':    'aviso de espera entre tentativas de pagamento',
  'validar-cpf.js':        'blocklist de CPF no checkout',
  'teto-tentativas-ip.js': 'teto de tentativas de pagamento por IP',
};

// Percorre caractere a caractere controlando o estado, para nao estragar
// aspas nem expressoes regulares. Um corta-comentario ingenuo por regex
// destruiria linhas como  /orderForm\/[^/]+\/transaction/i  -- as barras
// escapadas ali pareceriam o inicio de um comentario.
function tirarComentarios(fonte) {
  let saida = '';
  let i = 0;
  const n = fonte.length;

  // Uma barra comeca uma regex (e nao uma divisao) quando o ultimo caractere
  // significativo antes dela e um destes. Divisao nunca aparece depois deles.
  const ANTES_DE_REGEX = '=(,:[!&|?{};+-*%~^<>';

  const ultimoSignificativo = () => {
    for (let k = saida.length - 1; k >= 0; k--) {
      const c = saida[k];
      if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') return c;
    }
    return '';
  };

  while (i < n) {
    const c = fonte[i];
    const prox = fonte[i + 1];

    // comentario de linha: descarta ate a quebra (a quebra fica)
    if (c === '/' && prox === '/') {
      while (i < n && fonte[i] !== '\n') i++;
      continue;
    }

    // comentario de bloco
    if (c === '/' && prox === '*') {
      i += 2;
      while (i < n && !(fonte[i] === '*' && fonte[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // string
    if (c === '"' || c === "'" || c === '`') {
      const aspa = c;
      saida += c; i++;
      while (i < n) {
        if (fonte[i] === '\\') { saida += fonte[i] + fonte[i + 1]; i += 2; continue; }
        saida += fonte[i];
        if (fonte[i] === aspa) { i++; break; }
        i++;
      }
      continue;
    }

    // expressao regular
    if (c === '/' && ANTES_DE_REGEX.includes(ultimoSignificativo())) {
      saida += c; i++;
      let emClasse = false;
      while (i < n) {
        if (fonte[i] === '\\') { saida += fonte[i] + fonte[i + 1]; i += 2; continue; }
        if (fonte[i] === '[') emClasse = true;
        if (fonte[i] === ']') emClasse = false;
        saida += fonte[i];
        if (fonte[i] === '/' && !emClasse) { i++; break; }
        i++;
      }
      while (i < n && /[a-z]/.test(fonte[i])) { saida += fonte[i]; i++; }  // flags
      continue;
    }

    saida += c;
    i++;
  }
  return saida;
}

function limpar(texto) {
  return texto
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))       // espaco sobrando de comentario removido
    .filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''))  // no maximo 1 linha vazia
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

const linhas = (t) => t.split('\n').length;

const pedidos = process.argv.slice(2);
const alvos = pedidos.length ? pedidos : Object.keys(SCRIPTS);
const URL_WORKER = urlValidador();

mkdirSync(PUBLICO, { recursive: true });
const blocos = [];
for (const entrada of alvos) {
  if (!SCRIPTS[entrada]) {
    console.error(`! ${entrada} nao esta na lista SCRIPTS -- adicione o titulo dele la em cima`);
    process.exitCode = 1;
    continue;
  }
  const fonte = readFileSync(join(FONTE, entrada), 'utf8').replaceAll('__VALIDADOR_URL__', URL_WORKER);
  const publico = `// vtex-legacy-toolkit - ${SCRIPTS[entrada]}\n` + limpar(tirarComentarios(fonte));
  writeFileSync(join(PUBLICO, entrada), publico, 'utf8');
  blocos.push(publico);
  console.log(`fonte/${entrada} (${linhas(fonte)} linhas) -> publico/${entrada} (${linhas(publico)})`);
}

const final = join(PUBLICO, 'checkout6-custom.js');
writeFileSync(final,
  '// Gerado por checkout/gerar-producao.mjs -- nao edite aqui, edite checkout/fonte/.\n' +
  '// Cole ABAIXO do conteudo que ja existe no seu checkout6-custom.js.\n\n' +
  blocos.join('\n'), 'utf8');
console.log(`\npronto para colar: checkout/publico/checkout6-custom.js (Worker: ${URL_WORKER})`);
