/**
 * Rastreia UMA pessoa: perfil no Master Data, carrinho/orderForm e pedidos
 * dos ultimos 3 dias. Para quando um cliente diz "tentei e nao consegui".
 *
 *     npm run investigar -- 12345678909           (CPF, so numeros)
 *     npm run investigar -- fulano@email.com
 *     npm run investigar -- "Maria Silva"
 *
 * A causa mais comum que aparece aqui: e-mail digitado errado. A loja manda
 * o codigo de acesso para o e-mail digitado, entao um caractere trocado
 * trava a compra sem avisar ninguem. Buscar pelo NOME acha o cadastro certo
 * e o errado de uma vez.
 */
import { BASE, H } from "../lib/env.mjs";

const ALVO = (process.argv[2] || "").trim();
if (!ALVO) { console.log("uso: npm run investigar -- <cpf|email|nome>"); process.exit(1); }

const so = (s) => String(s || "").replace(/\D/g, "");
const desmascara = (e) => String(e || "").toLowerCase().replace(/-\d+b?\.ct\.vtex\.com\.br$/, "").trim();

async function pega(url, extra = {}) {
  const r = await fetch(encodeURI(url), { headers: { ...H, ...extra } });
  if (!r.ok) return null;
  return r.json();
}

const CAMPOS = "id,email,firstName,lastName,document,homePhone,createdIn,updatedIn," +
  "checkouttag,carttag,rclastcart,rclastcartvalue,rclastsessiondate,isCorporate,userId";

async function buscaCL(clausula) {
  const url = `${BASE}/api/dataentities/CL/search?_fields=${CAMPOS}&_where=${clausula}`;
  return (await pega(url, { "REST-Range": "resources=0-49" })) || [];
}

const digitos = so(ALVO);
let perfis = [];
if (digitos.length === 11) {
  perfis = await buscaCL(`(document=${digitos} OR document=${digitos.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4")})`);
} else if (ALVO.includes("@")) {
  perfis = await buscaCL(`(email=${ALVO})`);
} else {
  const [n, ...r] = ALVO.split(/\s+/);
  perfis = await buscaCL(`(firstName=*${n}* OR lastName=*${r.join(" ") || n}*)`);
}

console.log(`\n=== PERFIS NO MASTER DATA (${perfis.length}) para "${ALVO}" ===`);
for (const p of perfis) {
  console.log(`\n  ${p.firstName || ""} ${p.lastName || ""}  |  ${p.email}`);
  console.log(`  doc=${p.document}  tel=${p.homePhone}  id=${p.id}`);
  console.log(`  criado=${p.createdIn}   atualizado=${p.updatedIn}`);
  console.log(`  etapa no checkout (checkouttag)=${JSON.stringify(p.checkouttag)}`);
  console.log(`  ultimo carrinho (orderForm)=${p.rclastcart}  valor=${p.rclastcartvalue}  sessao=${p.rclastsessiondate}`);
  if (p.rclastcart) {
    const of = await pega(`${BASE}/api/checkout/pub/orderForm/${p.rclastcart}`);
    if (!of) console.log(`  >> orderForm ${p.rclastcart} nao pode ser lido (expirado ou sem permissao)`);
    else {
      console.log(`  >> orderForm: itens=${(of.items || []).length} total=${((of.value || 0) / 100).toFixed(2)}`);
      for (const m of (of.messages || [])) console.log(`     MENSAGEM [${m.status}] ${m.code}: ${m.text}`);
      const pd = of.paymentData || {};
      console.log(`     pagamentos no form: ${JSON.stringify((pd.payments || []).map((x) => x.paymentSystemName || x.paymentSystem))}`);
    }
  }
}

const emails = new Set(perfis.map((p) => desmascara(p.email)));

// --- Pedidos criados nos ultimos 3 dias, cruzando por CPF/email ---
const hoje = new Date();
const de = new Date(hoje.getTime() - 3 * 864e5).toISOString().slice(0, 10);
const ate = hoje.toISOString().slice(0, 10);
console.log(`\n=== PEDIDOS NO OMS entre ${de} e ${ate} que batem com essa pessoa ===`);
const ids = [];
for (let pg = 1; pg <= 10; pg++) {
  const d = await pega(`${BASE}/api/oms/pvt/orders?f_creationDate=creationDate:` +
    `[${de}T00:00:00.000Z TO ${ate}T23:59:59.999Z]&per_page=100&page=${pg}`);
  const l = (d && d.list) || [];
  ids.push(...l.map((o) => o.orderId));
  if (l.length < 100) break;
}
console.log(`(varrendo ${ids.length} pedidos da janela)`);
let achou = 0;
for (let i = 0; i < ids.length; i += 8) {
  const lote = await Promise.all(ids.slice(i, i + 8).map((id) => pega(`${BASE}/api/oms/pvt/orders/${id}`)));
  for (const p of lote.filter(Boolean)) {
    const c = p.clientProfileData || {};
    const em = desmascara(c.email);
    const doc = so(c.document);
    if (!(emails.has(em) || (digitos.length === 11 && doc === digitos))) continue;
    achou++;
    console.log(`\n  PEDIDO ${p.orderId}  status=${p.status}  ${p.creationDate}`);
    console.log(`  ${c.firstName} ${c.lastName} | ${em} | doc=${c.document}`);
    console.log(`  valor=${(p.value / 100).toFixed(2)}  autorizado=${p.authorizedDate || "NAO"}`);
    for (const t of (p.paymentData || {}).transactions || [])
      for (const pay of t.payments || [])
        console.log(`  pagamento: ${pay.paymentSystemName} tid=${t.transactionId} ${pay.installments}x`);
  }
}
if (!achou) console.log("  nenhum pedido criado — a compra nao passou da tela de pagamento.");
