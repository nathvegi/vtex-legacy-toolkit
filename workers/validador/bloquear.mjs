// ===========================================================================
// bloquear.mjs — adicionar ou remover e-mail/CPF da blocklist do validador
//
// USO
//   node bloquear.mjs email fraudador123@gmail.com "Fulano, card testing"
//   node bloquear.mjs cpf 123.456.789-00 "Fulano, card testing"
//   node bloquear.mjs lista                     (mostra o que ja esta bloqueado)
//   node bloquear.mjs remover email fulano@x.com
//   node bloquear.mjs remover cpf 123.456.789-00
//   node bloquear.mjs remover hash 7281dfb5     (quando voce nao tem mais o numero)
//
// O script guarda tudo em bloqueios.json e imprime o comando wrangler pronto
// para copiar e colar -- mesmo formato do vigia-dominios.py, que voce ja usa.
//
// O CPF NUNCA E GRAVADO. Nem aqui no arquivo, nem na KV da Cloudflare. Fica
// guardado o SHA-256 dele, os 3 ultimos digitos, a data e a sua anotacao. O
// Worker faz o mesmo hash do que a pessoa digita no checkout e compara.
//
// COMO DESFAZER UM ENGANO
// Hash nao volta para tras, entao a lista precisa ser identificavel de outro
// jeito. Por isso cada linha guarda os 3 ultimos digitos e a data -- servem
// para VOCE reconhecer a linha, nunca para identificar pessoa (3 digitos batem
// com 1 em cada 1000 CPFs; e rotulo, nao criterio). E se nem isso resolver,
// da para remover pelo proprio hash mostrado no "lista":
//   node bloquear.mjs remover hash 7281dfb5
// Assim um CPF digitado errado sempre pode sair da lista, mesmo que voce nao
// faca ideia de qual numero foi parar la.
//
// ALCANCE (leia antes de confiar demais nisto)
// So pega quem passa pelo navegador. Bot que fala direto com a API da VTEX nao
// executa o checkout e nao e checado. E o CPF so e visto quando digitado: quem
// ja tem cadastro tem o campo preenchido pelo perfil, e o orderForm devolve
// mascarado. Na pratica cobre o cadastro novo -- o caminho de quem inventa um
// e-mail por tentativa. Isso encarece e registra; nao resolve sozinho.
// ===========================================================================

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from '../../src/lib/config.mjs';

// Arquivos ao lado deste script, nao no diretorio atual: o menu e o vigia
// chamam daqui de qualquer lugar.
const AQUI = dirname(fileURLToPath(import.meta.url));
const ARQUIVO = join(AQUI, 'bloqueios.json');

function carregar() {
  if (!existsSync(ARQUIVO)) return { emails: [], cpfs: [] };
  try {
    const j = JSON.parse(readFileSync(ARQUIVO, 'utf8'));
    // Formato antigo gravava e-mail como string pura. Continua sendo lido:
    // vira objeto sem anotacao e, na proxima gravacao, ja sai no formato novo.
    const emails = (j.emails || []).map((e) =>
      typeof e === 'string' ? { v: e, nota: null, em: null } : e
    );
    return { emails, cpfs: j.cpfs || [] };
  } catch (e) {
    console.error(`! ${ARQUIVO} esta corrompido: ${e.message}`);
    process.exit(1);
  }
}

// Pasta de copia de seguranca (ex.: uma pasta do OneDrive, Google Drive ou
// Dropbox). Definida em BLOCKLIST_BACKUP_DIR no .env. Sem ela, nao ha backup
// -- e o aviso abaixo lembra disso a cada alteracao.
const PASTA_BACKUP = cfg('BLOCKLIST_BACKUP_DIR');

// POR QUE ISTO EXISTE
// Na Cloudflare sobe so o hash do CPF -- sem nome, sem motivo, sem data. Este
// arquivo e a UNICA coisa que liga um hash a uma pessoa. Se ele sumir, os CPFs
// continuam bloqueados para sempre e nao ha como saber quem sao nem como
// desfazer, porque hash nao volta atras. Nao pode viver num disco so. E nao
// vai para o git de proposito: tem nome de gente.
//
// Grava duas copias: bloqueios.json (espelho do estado atual) e
// bloqueios-AAAA-MM-DD.json (foto do dia). A foto do dia protege do caso
// chato: um engano de hoje ser espelhado por cima do estado bom.
function backup(texto) {
  if (!PASTA_BACKUP) {
    console.error('\n! Sem backup: defina BLOCKLIST_BACKUP_DIR no .env (pasta sincronizada na nuvem).');
    console.error('  O bloqueios.json e a unica coisa que liga um hash de CPF a uma pessoa.');
    return;
  }
  try {
    if (!existsSync(PASTA_BACKUP)) {
      console.error(`
! BACKUP NAO FEITO: a pasta ${PASTA_BACKUP} nao esta acessivel.`);
      console.error('  A lista foi gravada aqui, mas agora existe num lugar so.');
      console.error('  Confira se o disco/pasta esta acessivel e rode de novo.');
      return;
    }
    writeFileSync(join(PASTA_BACKUP, 'bloqueios.json'), texto, 'utf8');
    const hoje = new Date().toISOString().slice(0, 10);
    writeFileSync(join(PASTA_BACKUP, `bloqueios-${hoje}.json`), texto, 'utf8');
  } catch (e) {
    console.error(`
! BACKUP FALHOU: ${e.message}`);
    console.error('  A lista foi gravada aqui, mas agora existe num lugar so.');
  }
}

function salvar(dados) {
  const texto = JSON.stringify(dados, null, 2) + '\n';
  writeFileSync(ARQUIVO, texto, 'utf8');
  backup(texto);
}

const hashCpf = (cpf) =>
  createHash('sha256').update(cpf.replace(/\D/g, '')).digest('hex');

// Confere os digitos verificadores. Nao e antifraude -- e para voce nao
// bloquear um numero digitado errado e depois nao entender por que nao pegou.
function cpfValido(cpf) {
  const d = cpf.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const [ate, pos] of [[9, 10], [10, 11]]) {
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += Number(d[i]) * (pos - i);
    let dv = (soma * 10) % 11;
    if (dv === 10) dv = 0;
    if (dv !== Number(d[ate])) return false;
  }
  return true;
}

// As listas vao para arquivo e o wrangler le do arquivo.
//
// POR QUE NAO PASSAR O JSON NA LINHA DE COMANDO: o PowerShell 5.1 remove as
// aspas duplas ao repassar argumento para programa externo. O comando
//   wrangler kv key put ... '["fulano@gmail.com"]'
// chega no wrangler como  [fulano@gmail.com]  -- JSON invalido. A lista sobe
// quebrada, o Worker nao consegue ler, e o bloqueio simplesmente nao acontece,
// sem erro nenhum na tela. Aconteceu de verdade em 28/08/2026.
// Com --path o texto nunca passa pelo shell.
function comandos(dados) {
  // So o endereco vai para a KV. Nome e anotacao ficam no bloqueios.json:
  // servem para VOCE reconhecer a linha, o Worker nao tem uso para eles.
  writeFileSync(join(AQUI, 'blocklist-emails.json'), JSON.stringify(dados.emails.map((e) => e.v)), 'utf8');
  writeFileSync(join(AQUI, 'blocklist-cpfs.json'), JSON.stringify(dados.cpfs.map((c) => c.hash)), 'utf8');
  return [
    'npx wrangler kv key put --binding=CACHE blocklist-emails --path blocklist-emails.json --remote',
    'npx wrangler kv key put --binding=CACHE blocklist-cpfs --path blocklist-cpfs.json --remote',
  ];
}

// Confere o que esta REALMENTE na KV, em vez de assumir que subiu certo.
function comandosConferencia() {
  return [
    'npx wrangler kv key get --binding=CACHE blocklist-emails --remote',
    'npx wrangler kv key get --binding=CACHE blocklist-cpfs --remote',
  ];
}

function mostrar(dados) {
  console.log(`\nE-MAILS BLOQUEADOS (${dados.emails.length})`);
  dados.emails.forEach((e) => {
    var em = e.em ? ` em ${e.em}` : '';
    console.log(`  ${e.v}${em}`);
    if (e.nota) console.log(`      ${e.nota}`);
  });
  console.log(`\nCPFS BLOQUEADOS (${dados.cpfs.length}) -- guardados como hash`);
  dados.cpfs.forEach((c) => {
    var fim = c.fim ? `final ${c.fim}` : 'final ?';
    var em = c.em ? ` em ${c.em}` : '';
    console.log(`  ${c.hash.slice(0, 8)}  ${fim}${em}  ${c.nota || '(sem anotacao)'}`);
  });
  if (dados.cpfs.length) {
    console.log('\n  Para tirar um da lista sem ter o numero:');
    console.log('    node bloquear.mjs remover hash <os 8 caracteres da esquerda>');
  }
  console.log('');
}

// --- entrada ---------------------------------------------------------------
const [acao, ...resto] = process.argv.slice(2);
const dados = carregar();

if (acao === 'lista') {
  mostrar(dados);
  console.log('Para reenviar as listas para a Cloudflare:\n');
  comandos(dados).forEach((c) => console.log(`  ${c}\n`));
  process.exit(0);
}

if (acao === 'remover') {
  const [tipo, valor] = resto;
  if (!tipo || !valor) {
    console.error('uso: node bloquear.mjs remover email fulano@x.com');
    console.error('     node bloquear.mjs remover cpf 123.456.789-00');
    process.exit(1);
  }
  if (tipo === 'email') {
    const alvo = valor.trim().toLowerCase();
    const antes = dados.emails.length;
    dados.emails = dados.emails.filter((e) => e.v !== alvo);
    if (dados.emails.length === antes) { console.error(`! ${alvo} nao estava na lista`); process.exit(2); }
  } else if (tipo === 'cpf') {
    const h = hashCpf(valor);
    const antes = dados.cpfs.length;
    dados.cpfs = dados.cpfs.filter((c) => c.hash !== h);
    if (dados.cpfs.length === antes) {
      console.error('! esse CPF nao estava na lista');
      console.error('  Se voce nao tem certeza do numero, rode "node bloquear.mjs lista"');
      console.error('  e remova pelo hash: node bloquear.mjs remover hash <8 caracteres>');
      process.exit(1);
    }
  } else if (tipo === 'hash') {
    // Saida de emergencia: remove pelo hash mostrado no "lista", para quando o
    // numero foi digitado errado e ninguem sabe mais qual era.
    const prefixo = valor.trim().toLowerCase();
    if (prefixo.length < 6) {
      console.error('! use pelo menos 6 caracteres do hash, para nao remover a linha errada');
      process.exit(1);
    }
    const achados = dados.cpfs.filter((c) => c.hash.startsWith(prefixo));
    if (!achados.length) { console.error(`! nenhum hash comeca com "${prefixo}"`); process.exit(2); }
    if (achados.length > 1) {
      console.error(`! "${prefixo}" bate com ${achados.length} linhas. Use mais caracteres.`);
      process.exit(1);
    }
    dados.cpfs = dados.cpfs.filter((c) => c.hash !== achados[0].hash);
    console.log(`Removido: ${achados[0].hash.slice(0, 8)}  ${achados[0].nota || '(sem anotacao)'}`);
  } else {
    console.error(`! tipo desconhecido: ${tipo}`);
    process.exit(1);
  }
  salvar(dados);
  console.log('Removido. Rode o comando abaixo para atualizar a Cloudflare:\n');
  comandos(dados).forEach((c) => console.log(`  ${c}\n`));
  process.exit(0);
}

if (acao !== 'email' && acao !== 'cpf') {
  console.error('uso: node bloquear.mjs email <endereco> ["anotacao"]');
  console.error('     node bloquear.mjs cpf <cpf> ["anotacao"]');
  console.error('     node bloquear.mjs lista');
  console.error('     node bloquear.mjs remover <email|cpf> <valor>');
  process.exit(1);
}

const [valor, ...notaPartes] = resto;
const nota = notaPartes.join(' ').trim();

if (!valor) { console.error('! falta o valor'); process.exit(2); }

if (acao === 'email') {
  const email = valor.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error(`! "${email}" nao parece um e-mail`);
    console.error('  Falta o dominio depois do @ (o ".com", ".com.br"...).');
    console.error('  Cuidado ao copiar: duplo-clique no VS Code para no ponto e come o final.');
    process.exit(2);
  }
  if (dados.emails.some((e) => e.v === email)) {
    console.log(`${email} ja estava bloqueado. Nada a fazer.`);
    process.exit(0);
  }
  dados.emails.push({
    v: email,
    nota: nota || null,
    em: new Date().toISOString().slice(0, 10),
  });
  console.log(`\nBloqueado: ${email}`);
} else {
  if (!cpfValido(valor)) {
    console.error(`! "${valor}" nao e um CPF valido (digitos verificadores nao batem).`);
    console.error('  Confere o numero -- bloquear um CPF digitado errado nao pega ninguem.');
    process.exit(2);
  }
  const h = hashCpf(valor);
  if (dados.cpfs.some((c) => c.hash === h)) {
    console.log('Esse CPF ja estava bloqueado. Nada a fazer.');
    process.exit(0);
  }
  dados.cpfs.push({
    hash: h,
    fim: valor.replace(/\D/g, '').slice(-3),   // rotulo para voce achar a linha
    nota: nota || null,
    em: new Date().toISOString().slice(0, 10),
  });
  console.log(`\nBloqueado o CPF de final ${valor.replace(/\D/g, '').slice(-3)}.`);
  console.log(`Guardado como hash ${h.slice(0, 8)} -- o numero nao foi gravado em lugar nenhum.`);
  console.log(`Para desfazer: node bloquear.mjs remover hash ${h.slice(0, 8)}`);
}

if (nota) console.log(`Anotacao: ${nota}`);
salvar(dados);

console.log(`\nAgora cole isto no PowerShell, dentro da pasta validador:\n`);
comandos(dados).forEach((c) => console.log(`  ${c}\n`));
console.log('E confira se subiu certo -- tem que sair com aspas em volta de cada item:\n');
comandosConferencia().forEach((c) => console.log(`  ${c}\n`));
console.log(`Totais: ${dados.emails.length} e-mail(s), ${dados.cpfs.length} CPF(s).\n`);
