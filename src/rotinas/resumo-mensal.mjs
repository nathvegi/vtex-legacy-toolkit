// ROTINA MENSAL AUTOMATICA -- roda dia 1 e manda a taxa de recusa por e-mail.
//
//     npm run rotina:mensal
//
// E a versao sem plateia do item "taxa de recusa" do menu
// (python/mapa-mensal.py). Sem nenhuma pergunta interativa, entao pode ser
// agendada.
//
// O NUMERO QUE IMPORTA e a taxa de recusa do mes: e o que o adquirente /
// gateway (Pagar.me, Cielo, Stone, Adyen...) olha. Taxa alta por muito tempo
// leva a bloqueio da conta transacional -- foi o que aconteceu na loja onde
// isto nasceu. Faixa normal de e-commerce e 10% a 15%.
//
// Roda dia 1, mas olhando o MES QUE ACABOU DE FECHAR -- por isso o assunto
// nomeia o mes anterior, e nao o de hoje. Dia 1 as 9h o mes corrente tem nove
// horas de vida e nenhum numero util.

import { spawn } from 'node:child_process';
import { avisar } from '../lib/avisa.mjs';
import { ROOT, LOJA_NOME, cfg } from '../lib/config.mjs';

const AQUI = ROOT; // o comando abaixo roda a partir da raiz do projeto
const PYTHON = cfg('PYTHON', process.platform === 'win32' ? 'python' : 'python3');

function rodar(programa, args) {
  return new Promise((ok) => {
    let saida = '';
    const p = spawn(programa, args, {
      cwd: AQUI,
      shell: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    p.stdout.on('data', (d) => { saida += d.toString('utf8'); });
    p.stderr.on('data', (d) => { saida += d.toString('utf8'); });
    p.on('error', (e) => ok({ codigo: -1, saida: `falhou ao iniciar: ${e.message}` }));
    p.on('close', (codigo) => ok({ codigo, saida: saida.trim() }));
  });
}

const agora = new Date();
const anterior = new Date(agora.getFullYear(), agora.getMonth() - 1, 1);
const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
               'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeMes = `${MESES[anterior.getMonth()]}/${anterior.getFullYear()}`;

// O mapa-mensal recebe o ANO. Em 1 de janeiro o mes que fechou e dezembro do
// ano passado -- por isso o ano vem do mes anterior, nao de hoje.
console.log(`== taxa de recusa -- ano ${anterior.getFullYear()} ==`);
const r = await rodar(PYTHON, ['python/mapa-mensal.py', String(anterior.getFullYear())]);
console.log(r.saida);

// Lemos os numeros da tabela e decidimos aqui, em vez de confiar so no
// marcador "<<<" do mapa-mensal.py: os limiares ficam explicitos neste
// arquivo. (Numa versao antiga o marcador so aparecia acima de 60% e nunca
// disparou -- nem nos meses de 44% e 48% que levaram ao bloqueio da conta.)
const NORMAL = 15;      // teto da faixa normal de e-commerce
const INVESTIGAR = 30;  // a partir daqui: investigar o mes (menu > "Investigar periodo")

// Linhas do tipo:  2026-07        72       32    44%      40
const meses = [];
for (const linha of r.saida.split(/\r?\n/)) {
  const m = linha.match(/^\s*(\d{4}-\d{2})\s+(\d+)\s+(\d+)\s+(\d+)%/);
  if (m) meses.push({ mes: m[1], total: +m[2], negados: +m[3], taxa: +m[4] });
}

const chaveFechado = `${anterior.getFullYear()}-${String(anterior.getMonth() + 1).padStart(2, '0')}`;
const fechado = meses.find((x) => x.mes === chaveFechado);

// Mes com pouquissimo pedido da porcentagem sem significado (1 recusa em 2
// pedidos = 50%). Nao vale acordar ninguem por isso.
const relevantes = meses.filter((x) => x.total >= 10);
const ruins = relevantes.filter((x) => x.taxa > NORMAL);
const graves = relevantes.filter((x) => x.taxa >= INVESTIGAR);

const quebrou = r.codigo !== 0 || meses.length === 0;

const partes = [];
if (quebrou) partes.push('FALHOU');
else if (fechado) partes.push(`${nomeMes} em ${fechado.taxa}%`);
if (graves.length) partes.push('INVESTIGAR');
else if (ruins.length) partes.push('acima do normal');
else if (!quebrou) partes.push('dentro do normal');

const assunto = `${LOJA_NOME} mensal -- taxa de recusa -- ${partes.join(' | ')}`;

const corpo = [];
corpo.push(`Taxa de recusa, com ${nomeMes} ja fechado.`);
corpo.push('');

if (quebrou) {
  corpo.push('!! O script falhou ou nao devolveu tabela. A saida esta abaixo.');
} else {
  if (fechado) {
    corpo.push(`${nomeMes} fechou em ${fechado.taxa}% ` +
               `(${fechado.negados} negados de ${fechado.total} pedidos).`);
    corpo.push('');
  }
  corpo.push('O QUE PEDE ACAO SUA');
  if (graves.length) {
    corpo.push(`- ${graves.length} mes(es) em ${INVESTIGAR}% ou mais: ` +
               graves.map((x) => `${x.mes} (${x.taxa}%)`).join(', '));
    corpo.push('  Investigue com "Investigar periodo" no menu (npm start).');
    corpo.push('- E o numero que o adquirente olha. Taxa alta por meses seguidos');
    corpo.push('  leva a bloqueio da conta transacional.');
  } else if (ruins.length) {
    corpo.push(`- ${ruins.length} mes(es) acima da faixa normal (ate ${NORMAL}%): ` +
               ruins.map((x) => `${x.mes} (${x.taxa}%)`).join(', '));
    corpo.push('  Ainda nao e caso de investigar, mas vale acompanhar.');
  } else {
    corpo.push('- Nada. Todos os meses dentro da faixa normal de e-commerce.');
  }
  corpo.push('');
  corpo.push(`(faixa normal 10% a 15%; meses com menos de 10 pedidos sao ignorados,`);
  corpo.push(' porque a porcentagem neles nao significa nada)');
}

corpo.push('');
corpo.push('------------------------------------------------------------');
corpo.push(r.saida || '(sem saida)');

await avisar(assunto, corpo.join('\n'));
