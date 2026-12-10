#!/usr/bin/env node
/**
 * higieniza.mjs — higienização de base de e-mails (CSV de CRM / e-mail marketing)
 *
 *   node higieniza.mjs base-rd.csv
 *
 * Lê o CSV exportado do RD Station (latin-1 ou utf-8, detecta sozinho),
 * valida cada e-mail e grava:
 *   base-rd.higienizado.csv  — tudo, com colunas de diagnóstico
 *   base-rd.excluir.csv      — só os INVALIDO (pra subir no Excluir Leads)
 *   base-rd.revisar.csv      — só os SUSPEITO
 */

import { promises as dns } from 'node:dns';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validarEmail } from './validador-core.mjs';

const URL_LISTA = 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/master/disposable_email_blocklist.conf';
const CONCORRENCIA = 20;

// --- resolver com timeout, pra não travar em domínio morto -----------------
dns.setServers(['1.1.1.1', '8.8.8.8']);

const comTimeout = (p, ms = 5000) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), ms))]);

const resolver = {
  resolveMx: (d) => comTimeout(dns.resolveMx(d)),
  resolveIp: (h) => comTimeout(dns.resolve4(h)),
};

// --- leitura de CSV --------------------------------------------------------
function detectarDelimitador(linha) {
  const cand = [',', ';', '\t'];
  return cand.reduce((a, b) =>
    (linha.split(b).length > linha.split(a).length ? b : a), ',');
}

function parseCsv(texto) {
  const linhas = [];
  let campo = '', linha = [], dentroAspas = false;
  const delim = detectarDelimitador(texto.slice(0, texto.indexOf('\n')));

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (dentroAspas) {
      if (c === '"') {
        if (texto[i + 1] === '"') { campo += '"'; i++; }
        else dentroAspas = false;
      } else campo += c;
    } else if (c === '"') dentroAspas = true;
    else if (c === delim) { linha.push(campo); campo = ''; }
    else if (c === '\n') { linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return { linhas, delim };
}

function paraCsv(linhas, delim) {
  const esc = (v) => {
    const s = String(v ?? '');
    // A alternação vazia em /["\n\r]|/ casava com QUALQUER string, então todo
    // campo saía entre aspas. Sem o `|` final o teste volta a ser o correto.
    return /["\n\r]/.test(s) || s.includes(delim) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return linhas.map((l) => l.map(esc).join(delim)).join('\r\n');
}

async function lerArquivo(caminho) {
  const buf = await fs.readFile(caminho);

  // O RD Station exporta em UTF-16 LE com TAB, apesar da extensão .csv.
  // Este teste precisa vir antes do de utf-8: sobre bytes UTF-16 o caminho
  // latin-1 devolvia "E\0m\0a\0i\0l\0" e a coluna de e-mail nunca era achada.
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    console.log('  encoding detectado: utf-16 le (padrão do RD)');
    return new TextDecoder('utf-16le').decode(buf).replace(/^﻿/, '');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    console.log('  encoding detectado: utf-16 be');
    return new TextDecoder('utf-16be').decode(buf).replace(/^﻿/, '');
  }

  let txt = buf.toString('utf8');
  // U+FFFD = byte inválido em utf-8 -> quase certo que é latin-1 (padrão RD)
  if (txt.includes('\uFFFD')) {
    txt = new TextDecoder('latin1').decode(buf);
    console.log('  encoding detectado: latin-1 (convertido)');
  } else {
    console.log('  encoding detectado: utf-8');
  }
  return txt.replace(/^\uFEFF/, '');
}

// --- localizar colunas -----------------------------------------------------
const norm = (s) => String(s).toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

function acharColuna(cabecalho, termos) {
  for (let i = 0; i < cabecalho.length; i++) {
    const h = norm(cabecalho[i]);
    if (termos.some((t) => h === t)) return i;
  }
  for (let i = 0; i < cabecalho.length; i++) {
    const h = norm(cabecalho[i]);
    if (termos.some((t) => h.includes(t))) return i;
  }
  return -1;
}

function paraData(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;
  let d = new Date(s);
  if (isNaN(d)) {
    const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (br) d = new Date(`${br[3]}-${br[2]}-${br[1]}`);
  }
  return isNaN(d) ? null : d;
}

// --- pipeline --------------------------------------------------------------
async function main() {
  const entrada = process.argv[2];
  if (!entrada) {
    console.error('uso: node higieniza.mjs <arquivo.csv>');
    process.exit(1);
  }

  console.log(`\n[1/5] Lendo ${entrada}`);
  const texto = await lerArquivo(entrada);
  const { linhas, delim } = parseCsv(texto);
  if (linhas.length < 2) { console.error('CSV vazio'); process.exit(1); }

  const cabecalho = linhas[0];
  const dados = linhas.slice(1).filter((l) => l.some((c) => c && c.trim()));
  console.log(`  ${dados.length} linhas, ${cabecalho.length} colunas`);

  const iEmail = acharColuna(cabecalho, ['email', 'e-mail']);
  if (iEmail === -1) {
    console.error('coluna de e-mail não encontrada. cabeçalho:', cabecalho.join(' | '));
    process.exit(1);
  }
  const iAbertura = acharColuna(cabecalho, ['ultima abertura', 'ultimo email aberto', 'abertura']);
  const iClique = acharColuna(cabecalho, ['ultimo clique', 'clique']);
  const iConv = acharColuna(cabecalho, ['ultima conversao', 'data da ultima conversao']);
  const iBounce = acharColuna(cabecalho, ['bounce', 'hard bounce']);
  console.log(`  coluna e-mail: "${cabecalho[iEmail]}"${iAbertura > -1 ? ` | abertura: "${cabecalho[iAbertura]}"` : ''}${iBounce > -1 ? ` | bounce: "${cabecalho[iBounce]}"` : ''}`);

  console.log('\n[2/5] Baixando lista pública de descartáveis');
  let listaDescartaveis = new Set();
  try {
    const r = await fetch(URL_LISTA);
    listaDescartaveis = new Set((await r.text()).split('\n').map((l) => l.trim()).filter(Boolean));
    console.log(`  ${listaDescartaveis.size} domínios carregados`);
  } catch {
    console.log('  falhou — seguindo só com MX + heurística');
  }

  const dominios = new Set(dados.map((l) => (l[iEmail] || '').trim().toLowerCase().split('@')[1]).filter(Boolean));
  console.log(`\n[3/5] ${dominios.size} domínios únicos para ${dados.length} contatos`);
  console.log(`  (${(dados.length / Math.max(1, dominios.size)).toFixed(1)}x menos consultas DNS graças ao cache)`);

  console.log('\n[4/5] Validando');
  const cache = new Map();
  const agora = Date.now();
  const resultados = new Array(dados.length);
  let feitos = 0;

  async function trabalhar(inicio) {
    for (let i = inicio; i < dados.length; i += CONCORRENCIA) {
      const l = dados[i];
      const datas = [iAbertura, iClique, iConv]
        .filter((x) => x > -1).map((x) => paraData(l[x])).filter(Boolean);
      const maisRecente = datas.length ? Math.max(...datas.map((d) => d.getTime())) : null;

      resultados[i] = await validarEmail(l[iEmail], {
        resolver, cache, listaDescartaveis,
        engajamento: {
          hardBounce: iBounce > -1 && /^(sim|yes|true|1|hard)/i.test(String(l[iBounce] || '')),
          diasSemEngajar: maisRecente ? Math.floor((agora - maisRecente) / 86400000) : null,
        },
      });
      if (++feitos % 500 === 0) process.stdout.write(`\r  ${feitos}/${dados.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCORRENCIA }, (_, k) => trabalhar(k)));
  process.stdout.write(`\r  ${dados.length}/${dados.length}\n`);

  console.log('\n[5/5] Gravando');
  const novoCabecalho = [...cabecalho, 'status_validacao', 'risco', 'motivos', 'sugestao_correcao'];
  const todas = dados.map((l, i) => {
    const r = resultados[i];
    return [...l, r.status, r.risco, r.motivos.join('; '), r.sugestao || ''];
  });

  const base = path.join(path.dirname(entrada), path.basename(entrada, path.extname(entrada)));
  const escrever = async (suf, rows) => {
    const p = `${base}.${suf}.csv`;
    await fs.writeFile(p, '\uFEFF' + paraCsv([novoCabecalho, ...rows], delim), 'utf8');
    return p;
  };

  const excluir = todas.filter((r) => r[novoCabecalho.length - 4] === 'INVALIDO');
  const revisar = todas.filter((r) => r[novoCabecalho.length - 4] === 'SUSPEITO');

  const p1 = await escrever('higienizado', todas);
  const p2 = await escrever('excluir', excluir);
  const p3 = await escrever('revisar', revisar);

  // --- relatório
  const cont = { VALIDO: 0, SUSPEITO: 0, INVALIDO: 0 };
  const porMotivo = new Map();
  for (const r of resultados) {
    cont[r.status]++;
    if (r.status !== 'VALIDO') for (const m of r.motivos) {
      const chave = m.split('(')[0].trim();
      porMotivo.set(chave, (porMotivo.get(chave) || 0) + 1);
    }
  }
  const pct = (n) => ((n / dados.length) * 100).toFixed(1);
  console.log(`\n${'='.repeat(58)}`);
  console.log(`  VÁLIDOS    ${String(cont.VALIDO).padStart(7)}   ${pct(cont.VALIDO)}%`);
  console.log(`  SUSPEITOS  ${String(cont.SUSPEITO).padStart(7)}   ${pct(cont.SUSPEITO)}%`);
  console.log(`  INVÁLIDOS  ${String(cont.INVALIDO).padStart(7)}   ${pct(cont.INVALIDO)}%`);
  console.log('='.repeat(58));
  console.log('\n  Principais motivos:');
  [...porMotivo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .forEach(([m, n]) => console.log(`    ${String(n).padStart(6)}  ${m}`));
  console.log(`\n  ${p1}\n  ${p2}\n  ${p3}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
