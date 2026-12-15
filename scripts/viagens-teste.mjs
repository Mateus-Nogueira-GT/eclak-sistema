#!/usr/bin/env node
/**
 * Viagens de teste (revisão 11/12/2026): cria pela própria tela do sistema, com um login de Diretor, as 3 viagens
 * para a equipe testar de ponta a ponta. Todas param em "vendida e conferida": sem fatura e sem baixa, para não
 * gastar número de fatura nem lançar dinheiro. Os clientes e fornecedores criados levam "TESTE" no nome.
 *
 *   1. Cliente novo: "TESTE Fernanda Almeida" (+ Paulo), Portugal: Lisboa e Porto, Pix.
 *   2. O mesmo cliente volta: Bonito (MS), viagem nacional, com a filha Lívia (sem passaporte), boleto em 3x.
 *   3. "TESTE Ricardo Mendes" (+ Ana), França e Itália, boleto em 2x: a equipe inclui o passeio da Torre Eiffel
 *      por "Registrar negociação" e "Cobrar a diferença à parte", e o financeiro recebe a parcela nova.
 *
 * Uso (o Chrome do Mac é usado sem janela):
 *   ECLAK_URL=https://… ECLAK_EMAIL=… node scripts/viagens-teste.mjs
 * A senha é pedida no terminal, sem aparecer na tela nem ficar no histórico (ECLAK_SENHA também é aceita, para o
 * banco local). O script mostra o endereço e pede "sim" antes de gravar. Roda de novo sem duplicar.
 * CPF usado na fatura: 529.982.247-25, o CPF de exemplo comum em documentação (fictício).
 */
import { chromium } from "playwright-core";
import { createInterface } from "node:readline/promises";

const BASE = (process.env.ECLAK_URL ?? "").replace(/\/$/, "");
const EMAIL = process.env.ECLAK_EMAIL ?? "";
const CPF = "52998224725";
if (!BASE || !EMAIL) {
  console.error("Informe ECLAK_URL e ECLAK_EMAIL (login de Diretor).");
  process.exit(1);
}

/** Pergunta no terminal; `oculto` não ecoa o que é digitado. */
async function perguntar(texto, oculto = false) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (oculto) {
    rl._writeToOutput = (s) => {
      if (s.startsWith(texto)) process.stdout.write(texto);
    };
  }
  const r = await rl.question(texto);
  rl.close();
  if (oculto) process.stdout.write("\n");
  return r;
}

const resp = await perguntar(`Criar as 3 viagens de teste em ${BASE} com o login ${EMAIL}? Digite "sim": `);
if (resp.trim().toLowerCase() !== "sim") process.exit(0);
const SENHA = process.env.ECLAK_SENHA ?? (await perguntar("Senha: ", true));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const ir = (p) => page.goto(BASE + p, { waitUntil: "networkidle" });
const esperar = (ms = 1500) => page.waitForTimeout(ms);
const passo = (t) => console.log("•", t);

async function avisoDaTela() {
  const t = await page.locator("main [role=alert]").allInnerTexts();
  return t.filter(Boolean).join(" | ");
}
async function semErro(etapa) {
  const a = await avisoDaTela();
  if (a) throw new Error(`${etapa}: ${a}`);
}

async function entrar() {
  await ir("/login");
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', SENHA);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
}

/**
 * Viagem já criada? Procura a linha do destino na lista de viagens filtrada pelo cliente. Já vendida: devolve o id
 * (o script só confere de novo). Existe e não está vendida: para, para não criar outra pela metade.
 */
async function viagemExistente(cliente, destino) {
  await ir(`/viagens?busca=${encodeURIComponent(cliente)}`);
  const linha = page.locator("tr", { hasText: destino }).first();
  if (!(await linha.count())) return null;
  const href = await linha.locator('a[href^="/viagens/"]').first().getAttribute("href");
  if (!/Vendida/.test(await linha.innerText())) {
    throw new Error(`A viagem ${destino} de ${cliente} já existe e não está vendida (${BASE}${href}). Termine ou exclua e rode de novo.`);
  }
  return href.split("/")[2];
}

async function novaViagemClienteNovo({ titular, telefone, acompanhante, destino, ida, volta }) {
  await ir("/viagens/novo?novo=1");
  await page.getByLabel("Nome do titular*").pressSequentially(titular);
  await page.getByLabel("Telefone (WhatsApp)*").pressSequentially(telefone);
  if (acompanhante) {
    await page.getByRole("button", { name: "+ Acompanhante" }).click();
    await page.getByLabel("Nome do acompanhante 1").pressSequentially(acompanhante);
  }
  await page.getByLabel("Destino", { exact: true }).pressSequentially(destino);
  await page.getByLabel("Ida", { exact: true }).pressSequentially(ida);
  await page.getByLabel("Volta", { exact: true }).pressSequentially(volta);
  await page.getByRole("button", { name: "Criar viagem" }).click();
  await page.waitForURL(/\/viagens\/[0-9a-f-]{36}/, { timeout: 30000 });
  await page.waitForLoadState("networkidle");
  return new URL(page.url()).pathname.split("/")[2];
}

async function adicionarItem(tipo, servico, cidade, data1, data2) {
  await page.getByRole("button", { name: "Adicionar item" }).first().click();
  await esperar(400);
  await page.locator('label:has-text("Tipo") select').first().selectOption(tipo);
  await page.getByLabel(/serviço/i).first().pressSequentially(servico);
  await page.getByLabel("Cidade", { exact: true }).pressSequentially(cidade);
  const painel = page.locator("div", { has: page.getByText("Novo item", { exact: true }) }).last();
  const datas = painel.locator('input[type="date"]');
  // "ddmmaaaa" → "aaaa-mm-dd": fill substitui a data que o hotel novo já traz (as datas da viagem).
  const iso = (d) => `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}`;
  if (data1) await datas.nth(0).fill(iso(data1));
  if (data2) await datas.nth(1).fill(iso(data2));
  else if (data1) await datas.nth(1).fill("");
  await page.getByRole("button", { name: "Adicionar item" }).last().click();
  await esperar();
  await semErro(`item ${servico}`);
}

/** Cotação em BRL; o fornecedor é criado na hora se não existir ("TESTE …"). */
async function cotar(servico, valor, fornecedor, modalidade = "Net") {
  await page.locator("tr", { hasText: servico }).first().getByRole("button", { name: "Nova cotação", exact: true }).click();
  await esperar(500);
  await page.getByLabel(/^Valor em/).pressSequentially(valor);
  const campo = page.locator('label:has(> span:text-is("Fornecedor")) input').first();
  await campo.pressSequentially(fornecedor);
  await esperar(600);
  const existente = page.getByRole("option", { name: fornecedor, exact: true });
  if (await existente.count()) {
    await existente.first().click();
  } else {
    await page.getByRole("option", { name: /Cadastrar fornecedor/ }).click();
    await esperar(400);
    await page.locator('label:has-text("Modalidade") select').selectOption(modalidade);
    await page.getByRole("button", { name: "Cadastrar fornecedor" }).click();
    await esperar();
    await semErro(`fornecedor ${fornecedor}`);
  }
  // O fornecedor recém-escolhido precisa estar no campo antes de salvar.
  for (let i = 0; i < 20 && (await campo.inputValue()) !== fornecedor; i++) await esperar(250);
  await page.getByRole("button", { name: "Adicionar cotação" }).click();
  await esperar();
  if (await avisoDaTela()) {
    // Uma nova tentativa: escolhe o fornecedor de novo (já cadastrado) e salva.
    await campo.fill("");
    await campo.pressSequentially(fornecedor);
    await esperar(600);
    await page.getByRole("option", { name: fornecedor, exact: true }).first().click();
    await page.getByRole("button", { name: "Adicionar cotação" }).click();
    await esperar();
  }
  await semErro(`cotação ${servico}`);
}

async function enviarEAprovar(formaRotulo, parcelasBoleto) {
  await page.getByRole("button", { name: "Enviar para aprovação" }).first().click();
  await esperar(800);
  await page.locator('label:has-text("Forma de pagamento proposta") select').selectOption({ label: formaRotulo });
  if (parcelasBoleto) {
    const p = page.getByLabel("Parcelas do boleto");
    await p.fill("");
    await p.pressSequentially(String(parcelasBoleto));
  }
  await page.getByRole("button", { name: "Enviar para aprovação" }).last().click();
  await esperar(2500);
  // Margem negativa: o sistema pede confirmação antes de ir ao Diretor.
  const mesmoAssim = page.getByRole("button", { name: "Enviar mesmo assim" });
  if (await mesmoAssim.count()) {
    await mesmoAssim.click();
    await esperar(2500);
  }
  await semErro("envio para aprovação");
  const codigo = (await page.locator("main").innerText()).match(/ECL-\d{4}-\d{2}/)?.[0];
  await ir("/aprovacoes");
  await page.getByText(new RegExp(`${codigo} · versão \\d+`)).first().click();
  await esperar(1200);
  await page.getByRole("button", { name: /^Aprovar versão/ }).click();
  await esperar(1000);
  const comNegativa = page.getByRole("button", { name: "Sim, aprovar com margem negativa" });
  if (await comNegativa.count()) await comNegativa.click();
  await esperar(2000);
  await semErro("aprovação");
}

async function aceitar(viagemId, formaRotulo, parcelas) {
  await ir(`/propostas?viagem=${viagemId}`);
  await page.locator('label:has-text("Forma acordada") select').selectOption({ label: formaRotulo });
  await esperar(300);
  if (parcelas) await page.locator('label:has-text("Parcelas") select').selectOption(String(parcelas));
  await page.getByRole("button", { name: "Confirmar venda e avisar o financeiro" }).click();
  await esperar(3000);
  await semErro("aceite");
}

async function conferir(viagemId, nomeFatura, vencimentos = []) {
  await ir(`/viagens/${viagemId}`);
  if (!(await page.getByRole("button", { name: "Conferir e liberar para a fatura" }).count())) return;
  for (const [i, d] of vencimentos.entries()) await page.getByLabel(`Vencimento da parcela ${i + 1}`).pressSequentially(d);
  const nome = page.getByLabel("Fatura em nome de");
  if (!(await nome.inputValue())) await nome.pressSequentially(nomeFatura);
  const doc = page.getByLabel("CPF ou CNPJ da fatura");
  if (!(await doc.inputValue())) await doc.pressSequentially(CPF);
  await page.getByRole("button", { name: "Conferir e liberar para a fatura" }).click();
  await esperar(2500);
  await semErro("conferência");
}

/** Ficha do cliente (`/clientes/<id>`) pela linha da viagem na lista. */
async function clienteDaViagem(cliente, destino) {
  await ir(`/viagens?busca=${encodeURIComponent(cliente)}`);
  return page.locator("tr", { hasText: destino }).first().locator('a[href^="/clientes/"]').first().getAttribute("href");
}

// ---------------------------------------------------------------------------

try {
  await entrar();

  // 1. Cliente novo.
  passo("Viagem 1: cliente novo, Portugal");
  let v1Id = await viagemExistente("TESTE Fernanda", "Portugal: Lisboa e Porto");
  if (!v1Id) {
    v1Id = await novaViagemClienteNovo({ titular: "TESTE Fernanda Almeida", telefone: "66900000001", acompanhante: "TESTE Paulo Almeida", destino: "Portugal: Lisboa e Porto", ida: "10032027", volta: "20032027" });
    await adicionarItem("Hotelaria", "Hotel em Lisboa (teste)", "Lisboa", "10032027", "15032027");
    await adicionarItem("Hotelaria", "Hotel no Porto (teste)", "Porto", "15032027", "20032027");
    await adicionarItem("Transfer", "Transfer aeroporto Lisboa (teste)", "Lisboa", "10032027");
    await cotar("Hotel em Lisboa", "17000", "TESTE Hotel Lisboa");
    await cotar("Hotel no Porto", "19500", "TESTE Hotel Porto");
    await cotar("Transfer aeroporto", "900", "TESTE Transfers Portugal");
    await enviarEAprovar("Pix / cartão direto no fornecedor");
    await aceitar(v1Id, "Pix");
  }
  await conferir(v1Id, "TESTE Fernanda Almeida");
  const cliente1 = await clienteDaViagem("TESTE Fernanda", "Portugal: Lisboa e Porto");

  // 2. O mesmo cliente volta, viagem nacional, com a filha.
  passo("Viagem 2: o mesmo cliente volta, Bonito (MS)");
  let v2Id = await viagemExistente("TESTE Fernanda", "Bonito (MS)");
  if (!v2Id) {
    await ir(`${cliente1}/editar`);
    if (!(await page.locator('input[value="TESTE Lívia Almeida"]').count())) {
      const tipo = page.locator('label:has-text("Tipo de cliente") select');
      if (!(await tipo.inputValue())) await tipo.selectOption({ label: "Família" });
      // Sem nome de grupo, o sistema chama o cliente de "Família <sobrenome>" e o "TESTE" some.
      const grupo = page.getByLabel("Nome do grupo (opcional)");
      if (!(await grupo.inputValue()).startsWith("TESTE")) {
        await grupo.fill("");
        await grupo.pressSequentially("TESTE Família Almeida");
      }
      await page.getByRole("button", { name: "Adicionar pessoa" }).click();
      await esperar(400);
      const nomes = page.locator('label:has-text("Nome completo") input');
      await nomes.nth((await nomes.count()) - 1).pressSequentially("TESTE Lívia Almeida");
      const par = page.locator('label:has-text("Parentesco") input');
      await par.nth((await par.count()) - 1).pressSequentially("Filha");
      await page.getByRole("button", { name: "Salvar alterações" }).click();
      await esperar(3000);
      await semErro("cadastro da filha");
    }
    await ir(`/viagens/novo?cliente=${cliente1.split("/")[2]}`);
    await page.getByLabel("Destino", { exact: true }).pressSequentially("Bonito (MS)");
    await page.getByLabel("Ida", { exact: true }).pressSequentially("15072027");
    await page.getByLabel("Volta", { exact: true }).pressSequentially("20072027");
    await page.getByLabel("Viagem internacional (exige passaporte)").uncheck();
    const livia = page.getByLabel(/TESTE Lívia Almeida/);
    if (await livia.count()) await livia.check();
    await page.getByRole("button", { name: "Criar orçamento" }).click();
    await page.waitForURL(/\/viagens\/[0-9a-f-]{36}/, { timeout: 30000 });
    await page.waitForLoadState("networkidle");
    v2Id = new URL(page.url()).pathname.split("/")[2];
    await adicionarItem("Hotelaria", "Pousada em Bonito (teste)", "Bonito", "15072027", "20072027");
    await adicionarItem("Passeio", "Gruta do Lago Azul (teste)", "Bonito", "16072027");
    await cotar("Pousada em Bonito", "9800", "TESTE Pousada Bonito");
    await cotar("Gruta do Lago Azul", "450", "TESTE Passeios Bonito", "Comissionado");
    await enviarEAprovar("Boleto", 3);
    await aceitar(v2Id, "Boleto", 3);
  }
  await conferir(v2Id, "TESTE Fernanda Almeida", ["10012027", "10022027", "10032027"]);

  // 3. Cliente que vai comprar o passeio depois.
  passo("Viagem 3: França e Itália (para incluir o passeio à parte)");
  let v3Id = await viagemExistente("TESTE Ricardo", "França e Itália");
  if (!v3Id) {
    v3Id = await novaViagemClienteNovo({ titular: "TESTE Ricardo Mendes", telefone: "66900000002", acompanhante: "TESTE Ana Mendes", destino: "França e Itália", ida: "05052027", volta: "17052027" });
    await adicionarItem("Hotelaria", "Hotel em Paris (teste)", "Paris", "05052027", "10052027");
    await adicionarItem("Trem", "Trem Paris x Milão (teste)", "Paris", "10052027");
    await adicionarItem("Hotelaria", "Hotel em Roma (teste)", "Roma", "10052027", "17052027");
    await cotar("Hotel em Paris", "21500", "TESTE Hotel Paris");
    await cotar("Trem Paris", "2500", "TESTE Trens Europa");
    await cotar("Hotel em Roma", "25800", "TESTE Hotel Roma");
    await enviarEAprovar("Boleto", 2);
    await aceitar(v3Id, "Boleto", 2);
  }
  await conferir(v3Id, "TESTE Ricardo Mendes");

  console.log("\nPronto. Viagens:");
  for (const id of [v1Id, v2Id, v3Id]) console.log(`  ${BASE}/viagens/${id}`);
} catch (e) {
  console.error("\nParou:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
