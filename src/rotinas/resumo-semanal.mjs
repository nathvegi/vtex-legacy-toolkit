// ROTINA SEMANAL AUTOMATICA -- roda toda segunda e manda o resultado por e-mail.
//
//     npm run rotina:semanal
//
// E a versao sem plateia dos itens "clientes para recuperar" e "dominio de
// ataque novo" do menu. Faz exatamente o que eles fazem; o que muda e que
// ninguem precisa estar na frente do computador:
//   1. src/recuperacao/clientes-travados.mjs -> quem montou carrinho, nao comprou, e nao e bot
//   2. python/vigia-dominios.py             -> apareceu dominio descartavel novo?
//
// Nao tem nenhuma pergunta interativa: pode ser agendada (cron / Agendador
// de Tarefas) sem ficar pendurada esperando uma tecla.
//
// O E-MAIL LEVA A DECISAO, NAO O DESPEJO. Assunto com o numero que importa, e
// corpo dizendo o que exige acao sua. Os arquivos continuam sendo gerados no
// mesmo lugar de sempre -- o e-mail avisa, nao substitui.

import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { avisar } from '../lib/avisa.mjs';
import { ROOT, SAIDA as SAIDA_RAIZ, LOJA_NOME, cfg } from '../lib/config.mjs';

const AQUI = ROOT; // os comandos abaixo rodam a partir da raiz do projeto
const SAIDA = join(SAIDA_RAIZ, 'clientes-travados');
// "python" no Windows, "python3" no macOS/Linux. Sobrescreva com PYTHON no .env.
const PYTHON = cfg('PYTHON', process.platform === 'win32' ? 'python' : 'python3');

// Roda um comando e devolve a saida, sem nunca lancar excecao: se o passo 1
// falhar, o passo 2 ainda tem que rodar e o e-mail tem que sair contando o
// que quebrou. Silencio e o unico resultado inaceitavel aqui.
function rodar(programa, args) {
  return new Promise((ok) => {
    let saida = '';
    const p = spawn(programa, args, {
      cwd: AQUI,
      shell: true,
      // Sem isto o python escreve em cp1252 e os acentos chegam quebrados.
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    p.stdout.on('data', (d) => { saida += d.toString('utf8'); });
    p.stderr.on('data', (d) => { saida += d.toString('utf8'); });
    p.on('error', (e) => ok({ codigo: -1, saida: `falhou ao iniciar: ${e.message}` }));
    p.on('close', (codigo) => ok({ codigo, saida: saida.trim() }));
  });
}

// Conta linhas de dados de um CSV (desconta o cabecalho e o BOM do Excel).
function linhas(arquivo) {
  const caminho = join(SAIDA, arquivo);
  if (!existsSync(caminho)) return null;
  const txt = readFileSync(caminho, 'utf8').replace(/^﻿/, '').trim();
  if (!txt) return 0;
  return Math.max(0, txt.split(/\r?\n/).length - 1);
}

const hoje = new Date().toLocaleDateString('pt-BR');

console.log('== 1/2  clientes para recuperar ==');
const clientes = await rodar(process.execPath, ['src/recuperacao/clientes-travados.mjs']);
console.log(clientes.saida);

console.log('\n== 2/2  dominio de ataque novo ==');
const dominios = await rodar(PYTHON, ['python/vigia-dominios.py']);
console.log(dominios.saida);

// --- monta o e-mail --------------------------------------------------------

const nRecuperar = linhas('clientes-para-ajudar.csv');
const nOlhar = linhas('para-olhar.csv');

// O vigia-dominios imprime "ACAO NECESSARIA" quando achou dominio novo. E o
// unico sinal da semana que pode exigir bloqueio imediato, entao ele manda no
// assunto -- assunto e a unica parte que voce le com o celular na mao.
const dominioNovo = /ACAO NECESSARIA/i.test(dominios.saida);
const quebrou = clientes.codigo !== 0 || dominios.codigo !== 0;

const partes = [];
if (quebrou) partes.push('FALHOU');
if (dominioNovo) partes.push('DOMINIO NOVO');
partes.push(nRecuperar === null ? 'lista nao gerada' : `${nRecuperar} para recuperar`);
if (nOlhar) partes.push(`${nOlhar} para decidir`);

const assunto = `${LOJA_NOME} semanal ${hoje} -- ${partes.join(' | ')}`;

const corpo = [];
corpo.push(`Rotina semanal de ${hoje}.`);
corpo.push('');

if (quebrou) {
  corpo.push('!! ALGUMA COISA FALHOU -- veja os detalhes mais abaixo.');
  corpo.push('');
}

corpo.push('O QUE PEDE ACAO SUA');
if (dominioNovo) {
  corpo.push('- Apareceu dominio de e-mail descartavel novo. Use "Bloquear dominio"');
  corpo.push('  no menu (npm start) para bloquear. O detalhe esta no fim deste e-mail.');
} else {
  corpo.push('- Dominio novo: nenhum. O validador continua cobrindo tudo.');
}
if (nRecuperar) {
  corpo.push(`- ${nRecuperar} cliente(s) para recuperar. As mensagens prontas estao em:`);
  corpo.push('  saida/clientes-travados/mensagens-para-enviar.txt');
} else if (nRecuperar === 0) {
  corpo.push('- Nenhum cliente para recuperar nesta semana.');
} else {
  corpo.push('- A lista de recuperacao NAO foi gerada. Provavel causa: o arquivo');
  corpo.push('  clientes-para-ajudar.csv estava aberto no Excel (o Windows trava');
  corpo.push('  a gravacao) ou o script falhou -- veja a saida abaixo.');
}
if (nOlhar) {
  corpo.push(`- ${nOlhar} caso(s) em cima do muro, esperando decisao sua, em:`);
  corpo.push('  saida/clientes-travados/para-olhar.csv');
}

corpo.push('');
corpo.push('------------------------------------------------------------');
corpo.push('1 - CLIENTES PARA RECUPERAR');
corpo.push('------------------------------------------------------------');
corpo.push(clientes.saida || '(sem saida)');
corpo.push('');
corpo.push('------------------------------------------------------------');
corpo.push('2 - DOMINIO DE ATAQUE NOVO');
corpo.push('------------------------------------------------------------');
corpo.push(dominios.saida || '(sem saida)');

await avisar(assunto, corpo.join('\n'));
