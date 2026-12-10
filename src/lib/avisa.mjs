// Manda um aviso por e-mail através do Worker "avisos" (workers/avisos).
//
// POR QUE ISTO EXISTE
// As rotinas semanal e mensal rodam sozinhas, agendadas. Relatório que fica
// só no arquivo não gera decisão: o aviso chega na sua caixa de entrada com
// o que pede ação sua já no assunto.
//
// USO (como módulo):
//   import { avisar } from '../lib/avisa.mjs';
//   await avisar('assunto', 'texto do corpo');
//
// CONFIGURAÇÃO (.env): AVISO_URL (ex.: https://vtex-avisos.SEU.workers.dev/avisar)
//                      AVISO_TOKEN (o mesmo cadastrado como secret no Worker)
// Sem as duas, o envio é pulado com um aviso na tela. É opcional.
//
// NUNCA DERRUBA QUEM CHAMOU. Se o envio falhar, escreve o motivo na tela e
// devolve false. Uma rotina de análise não pode morrer porque o e-mail caiu:
// o resultado dela continua valendo, gravado no arquivo de sempre.

import { cfg } from './config.mjs';

export async function avisar(assunto, texto) {
  const API = cfg('AVISO_URL');
  const token = cfg('AVISO_TOKEN');
  if (!API || !token) {
    console.log('[aviso] AVISO_URL/AVISO_TOKEN não estão no .env -- e-mail não enviado.');
    return false;
  }
  try {
    const r = await fetch(API, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ assunto, texto }),
      // Sem isto, uma queda de rede deixa a rotina pendurada indefinidamente.
      signal: AbortSignal.timeout(20000),
    });
    const resposta = await r.json().catch(() => ({}));
    if (resposta.enviado) {
      console.log(`[aviso] e-mail enviado (${resposta.id || 'sem id'}).`);
      return true;
    }
    console.log(`[aviso] NAO enviado: ${resposta.erro || `HTTP ${r.status}`}`);
    return false;
  } catch (e) {
    console.log(`[aviso] NAO enviado: ${e.message || e}`);
    return false;
  }
}
