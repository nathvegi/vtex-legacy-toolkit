// Credenciais da VTEX para os scripts que falam com a API da loja.
//
// Exige VTEX_ACCOUNT, VTEX_APP_KEY e VTEX_APP_TOKEN (no .env da raiz ou no
// ambiente). Reexporta tudo de config.mjs, então um script só precisa de:
//
//   import { BASE, H, pastaDe } from "../lib/env.mjs";
//
// Como criar a chave: Admin VTEX > Configurações da conta > Chaves de
// aplicação (ou "Account settings > Application keys"). Dê a ela um papel
// (role) com permissão de leitura em OMS, Pagamentos, Master Data e Catálogo
// (o catálogo só é lido, para o nome do produto no carrinho).
import { exige } from "./config.mjs";
export * from "./config.mjs";

const DICA = "Crie uma chave de aplicação no Admin VTEX e preencha o .env.";
export const ACCOUNT = exige("VTEX_ACCOUNT", DICA);
const KEY = exige("VTEX_APP_KEY", DICA);
const TOKEN = exige("VTEX_APP_TOKEN", DICA);

/** API "commercestable": OMS, Master Data, Catálogo, Checkout, Logística. */
export const BASE = `https://${ACCOUNT}.vtexcommercestable.com.br`;

/** API de Pagamentos (gateway): transações, interações, dados de cartão. */
export const PAGAMENTOS = `https://${ACCOUNT}.vtexpayments.com.br/api/pvt`;

/** Headers de autenticação para qualquer chamada privada (pvt). */
export const H = {
  "X-VTEX-API-AppKey": KEY,
  "X-VTEX-API-AppToken": TOKEN,
  Accept: "application/json",
};
