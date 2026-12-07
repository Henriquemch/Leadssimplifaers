import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import proxy from "../netlify/functions/leadpilot.mjs";

test("Netlify proxy fails closed when Worker URL is not configured", async () => {
  const previous = process.env.LEADPILOT_WORKER_URL;
  delete process.env.LEADPILOT_WORKER_URL;
  try {
    const response = await proxy(new Request("https://leadpilot.test/.netlify/functions/leadpilot/auth/session"));
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.ok, false);
  } finally {
    if (previous !== undefined) process.env.LEADPILOT_WORKER_URL = previous;
  }
});

test("frontend contains the four approved workflow tabs and no browser admin token", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const tab of ["search", "identification", "potential", "rejected"]) {
    assert.match(html, new RegExp('data-tab="' + tab + '"'));
    assert.match(html, new RegExp('id="tab-' + tab + '"'));
  }
  assert.match(html, /copySabiNifs/);
  assert.match(html, /importSabiCsv/);
  assert.doesNotMatch(html, /app\.apollo\.io|app\.lusha\.com/);
  assert.doesNotMatch(html, /ADMIN_TOKEN|INGEST_SECRET|SESSION_SECRET/);
  const scriptStart = html.indexOf("<script>") + "<script>".length;
  const scriptEnd = html.indexOf("</script>", scriptStart);
  assert.ok(scriptStart >= 8 && scriptEnd > scriptStart);
  assert.equal(html.indexOf("<script>", scriptEnd), -1);
  assert.doesNotThrow(() => new Function(html.slice(scriptStart, scriptEnd)));
});

test("SABI CSV parser maps the manager name, not the company name", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf("function normalizeSabiHeader(value){");
  const end = html.indexOf("async function importSabiCsv()", start);
  assert.ok(start >= 0 && end > start, "SABI parser helpers must exist in the frontend");
  const parseSabiCsv = new Function(html.slice(start, end) + "; return parseSabiCsv;")();
  const rows = parseSabiCsv("\uFEFFNIF Code;DM Full name;DM Job title;email portugal;Telephone\n501234567;João Silva;Administrador;joao@exemplo.pt;+351210000000");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nif, "501234567");
  assert.equal(rows[0].full_name, "João Silva");
  assert.equal(rows[0].job_title, "Administrador");
  assert.equal(rows[0].email, "joao@exemplo.pt");
});

test("discovery results persist locally and exclusion does not launch a replacement search", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /leadpilot\.discovery-results\.v1/);
  assert.match(html, /localStorage\.setItem\(DISCOVERY_CACHE_KEY/);
  assert.match(html, /function restoreDiscoveryResults\(\)/);
  const start = html.indexOf('root.querySelectorAll("[data-disqualify]")');
  const end = html.indexOf('root.querySelectorAll("[data-add-lead]")', start);
  assert.ok(start >= 0 && end > start, "discovery exclusion handler must exist");
  assert.doesNotMatch(html.slice(start, end), /searchDiscovery\(\)/);
  assert.match(html, /state\.discoveryResults=state\.discoveryResults\.filter/);
});


test("adding a discovery lead does not navigate away from the search tab", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf('root.querySelectorAll("[data-add-lead]")');
  const end = html.indexOf("\\n}", start);
  assert.ok(start >= 0);
  const handler = html.slice(start, end > start ? end : start + 900);
  assert.equal(handler.includes("await loadCompanies()"), true);
  assert.equal(handler.includes("switchTab("), false);
  assert.equal(handler.includes("selectCompany("), false);
});

test("discovery exclusion needs no browser confirmation and stays on the current tab", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf('root.querySelectorAll("[data-disqualify]")');
  const end = html.indexOf('root.querySelectorAll("[data-add-lead]")', start);
  const handler = html.slice(start, end);
  assert.equal(handler.includes("confirm("), false);
  assert.equal(handler.includes("switchTab("), false);
  assert.equal(handler.includes("loadRejected()"), true);
});


test("discovery rejection reasons and rejected archive filters are available", async () => {
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.match(html,/data-reject-reason/);
 assert.match(html,/contacted_recently/);
 assert.match(html,/current_customer/);
 assert.match(html,/rejectedNif/);
 assert.match(html,/rejectedReason/);
 assert.match(html,/rejectedDate/);
});

test("Lusha role selection is configurable per company and validated before any reveal", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const role of ["Gerente / Administrador", "Diretor Comercial", "Responsável de Concursos Públicos", "Diretor de Produção", "Business Development"]) {
    assert.ok(html.includes(role));
    assert.match(html, /data-lusha-role=/);
  }
  assert.match(html, /leadpilot\.lusha\.roles\./);
  assert.match(html, /Validar perfis selecionados/);
  assert.match(html, /Nenhum crédito foi consumido/);
  assert.match(html, /lushaRoleInputs\.filter\(x=>x\.checked\)/);
  assert.match(html, /afterbegin/);
});

test("Discovery supports commercial rejection and direct CRM contact promotion to Potential Clients", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const worker = await readFile(new URL("../worker/index.mjs", import.meta.url), "utf8");
  assert.match(html, /no_commercial_value/);
  assert.match(html, /Sem valor comercial/);
  assert.match(html, /data-quick-toggle/);
  assert.match(html, /data-quick-add/);
  assert.match(html, /Guardar e enviar para Potenciais clientes/);
  assert.match(html, /\/api\/leads\/quick-promote/);
  assert.match(worker, /no_commercial_value: "Sem valor comercial"/);
  assert.match(worker, /\/api\/leads\/quick-promote/);
  assert.match(worker, /decision_maker_found','manual',CURRENT_TIMESTAMP/);
  assert.match(worker, /INSERT INTO decision_makers/);
  assert.match(worker, /decision_maker.*selected/);
});
