/**
 * Quem é "a casa": endereços da própria loja usados para testar o checkout.
 *
 * Pedido de teste da equipe suja os relatórios (vira "cliente travado",
 * infla a taxa de recusa). A lista mora em config/conta-da-casa.json, num
 * lugar só, lida por este módulo e pelo equivalente Python
 * (python/conta_da_casa.py). Mexer no .json vale para todos os relatórios.
 *
 * Por que domínio e não só lista de e-mail: um filtro por e-mail exato deixa
 * passar aliases como voce+teste1@sualoja.com.br. Casar o domínio pega
 * qualquer alias, hoje e no futuro.
 */
import { leConfigJson } from "./config.mjs";

const REGRA = { dominios: [], emails: [], prefixos: [], nomes: [], ...leConfigJson("conta-da-casa.json") };

/** A VTEX mascara o e-mail do pedido com sufixo -123456b.ct.vtex.com.br.
 *  Sem tirar isso, nenhuma comparação de e-mail funciona. */
export const desmascara = (e) =>
  String(e || "").toLowerCase().trim().replace(/-\d+b?\.ct\.vtex\.com\.br$/, "");

export function ehContaDaCasa(email) {
  const e = desmascara(email);
  if (!e) return false;
  if (REGRA.dominios.some((d) => e.endsWith("@" + d.toLowerCase()))) return true;
  if (REGRA.emails.some((x) => e === x.toLowerCase())) return true;
  if (REGRA.prefixos.some((p) => e.startsWith(p.toLowerCase()))) return true;
  return false;
}
