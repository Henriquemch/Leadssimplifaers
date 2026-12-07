import test from "node:test";
import assert from "node:assert/strict";
import app from "../worker/index.mjs";

const env = {
  DB: {
    prepare(sql) {
      return {
        bind(...values) { return { sql, values, async all() { return { results: sql.includes("PRAGMA table_info(companies)") ? ["linkedin_company_url","linkedin_status","contact_research_status","lead_source","potential_client_at"].map(name => ({ name })) : [] }; } }; }
      };
    },
    async batch(statements) { return statements.map(() => ({ success: true })); }
  },
  ADMIN_PASSWORD: "admin-test-password",
  SESSION_SECRET: "test-session-secret-with-at-least-32-characters",
  APP_ORIGIN: "https://app.leadpilot.test",
  INGEST_SECRET: "ingest-test-secret"
};


async function adminCookie() {
  const response = await app.fetch(new Request("https://leadpilot.test/auth/login", {
    method: "POST",
    headers: { origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}


test("login rejects an invalid origin and invalid password", async () => {
  const badOrigin = await app.fetch(new Request("https://leadpilot.test/auth/login", {
    method: "POST", headers: { origin: "https://evil.test", "content-type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  assert.equal(badOrigin.status, 403);
  const badPassword = await app.fetch(new Request("https://leadpilot.test/auth/login", {
    method: "POST", headers: { origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ password: "wrong" })
  }), env);
  assert.equal(badPassword.status, 401);
});

test("session endpoint validates signed cookie", async () => {
  const cookie = await adminCookie();
  const response = await app.fetch(new Request("https://leadpilot.test/auth/session", {
    headers: { cookie }
  }), env);
  assert.deepEqual(await response.json(), { ok: true, authenticated: true });
});

test("mutating API rejects requests without the configured origin", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/qualification", {
    method: "PATCH", headers: { cookie: await adminCookie(), origin: "https://evil.test", "content-type": "application/json" },
    body: JSON.stringify({ status: "approved" })
  }), envWithCompany({ id: "c1", qualification_status: "pending" }));
  assert.equal(response.status, 403);
});

test("health is public and reports D1 binding", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/health"), env);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.database_configured, true);
  assert.equal(data.schema_check.linkedin_status, true);
  assert.equal(data.schema_check.contact_research_status, true);
});

test("company list rejects missing credentials", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies"), env);
  assert.equal(response.status, 401);
});

test("company list accepts a signed session cookie", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies", {
    headers: { cookie: await adminCookie() }
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).companies, []);
});

test("compact BASE import stores one company profile and rejects contract-row payloads", async () => {
  const denied = await app.fetch(new Request("https://leadpilot.test/internal/import/batch", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ companies: [] })
  }), env);
  assert.equal(denied.status, 401);
  let executed = 0;
  const localEnv = { ...env, DB: { ...env.DB, async batch(statements) { executed = statements.length; return statements.map(() => ({ success: true })); } } };
  const accepted = await app.fetch(new Request("https://leadpilot.test/internal/import/batch", {
    method: "POST", headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies: [{
      id: "nif:501000000", nif: "501000000", name: "Empresa BASE", evidence_type: "awardee",
      contract_count: 3, awardee_contract_count: 2, competitor_contract_count: 1,
      awarded_value_total: 1200, latest_contract_date: "2026-10-01",
      top_cpv_json: '[{"cpv":"45000000-7","contracts":2}]',
      top_authorities_json: "[]", recent_contracts_json: "[]"
    }] })
  }), localEnv);
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).profiles_saved, 1);
  assert.equal(executed, 1);
  const invalid = await app.fetch(new Request("https://leadpilot.test/internal/import/batch", {
    method: "POST", headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies: [{ id: "nif:123", nif: "123", name: "Inválida" }] })
  }), env);
  assert.equal(invalid.status, 400);
  const oldFormat = await app.fetch(new Request("https://leadpilot.test/internal/import/batch", {
    method: "POST", headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies: [], procurements: [{ source_id: "raw-row" }] })
  }), env);
  assert.equal(oldFormat.status, 400);
  const oversized = await app.fetch(new Request("https://leadpilot.test/internal/import/batch", {
    method: "POST", headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies: Array.from({length: 51},(_,i)=>({id:"nif:50100000"+i,nif:"50100000"+i,name:"Empresa"})) })
  }), env);
  assert.equal(oversized.status, 400);
});


test("BASE discovery allows independent optional filters and bounds results", async () => {
  const cookie = await adminCookie();
  const broad = await app.fetch(new Request("https://leadpilot.test/api/discovery/search", {
    headers: { cookie }
  }), env);
  assert.equal(broad.status, 200);
  assert.equal((await broad.json()).limit, 30);
  const filtered = await app.fetch(new Request("https://leadpilot.test/api/discovery/search?q=empresa&limit=500", {
    headers: { cookie }
  }), env);
  assert.equal(filtered.status, 200);
  assert.equal((await filtered.json()).limit, 30);
});

test("CPV discovery searches all imported contract records, not only top-five profile CPVs", async () => {
  let capturedSql = "", capturedValues = [];
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...values) { capturedSql = sql; capturedValues = values; return { async all() { return { results: [] }; } }; } };
      }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/discovery/search?cpv=45000000-7", {
    headers: { cookie: await adminCookie() }
  }), localEnv);
  assert.equal(response.status, 200);
  assert.ok(capturedSql.includes("EXISTS (SELECT 1 FROM discovery_contracts dc"));
  assert.ok(capturedSql.includes("dc.cpv LIKE ?"));
  assert.ok(!capturedSql.includes("json_each(d.top_cpv_json)"));
  assert.ok(capturedValues.includes("45000000-7%"));
});

test("administrative exclusions reject unknown reasons", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/admin/exclusions", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ nif: "501000000", reason: "invented_reason" })
  }), env);
  assert.equal(response.status, 400);
});

test("adding a BASE profile creates the lead and history in one D1 batch", async () => {
  let batchSize = 0;
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          sql,
          bind(...values) {
            return {
              sql, values,
              async all() {
                if (sql.includes("FROM discovery_profiles")) return { results: [{
                  id: "nif:501000000", nif: "501000000", name: "Empresa BASE",
                  source_url: "https://www.base.gov.pt/Base4/pt/", evidence_type: "awardee",
                  contract_count: 2, awardee_contract_count: 2, competitor_contract_count: 0,
                  awarded_value_total: 1200, latest_contract_date: "2026-10-01",
                  top_cpv_json: "[]", top_authorities_json: "[]", recent_contracts_json: "[]"
                }] };
                return { results: [] };
              }
            };
          }
        };
      },
      async batch(statements) { batchSize = statements.length; return statements.map(() => ({ success: true })); }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/leads", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ nif: "501000000", reason: "contacted_recently" })
  }), localEnv);
  assert.equal(response.status, 201);
  assert.equal(batchSize, 3);
});

test("batch ingestion rejects missing credentials", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/internal/companies/batch", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ companies: [{ id: "nif:501000000", name: "Empresa" }] })
  }), env);
  assert.equal(response.status, 401);
});

test("batch ingestion validates stable ID and name", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/internal/companies/batch", {
    method: "POST",
    headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies: [{ id: "nif:501000000", name: "Empresa", evidence_type: "awardee" }] })
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, received: 1, executed: 1 });
});

test("batch ingestion rejects over 100 records", async () => {
  const companies = Array.from({ length: 101 }, (_, i) => ({ id: String(i), name: "Empresa" }));
  const response = await app.fetch(new Request("https://leadpilot.test/internal/companies/batch", {
    method: "POST",
    headers: { authorization: "Bearer ingest-test-secret", "content-type": "application/json" },
    body: JSON.stringify({ companies })
  }), env);
  assert.equal(response.status, 400);
});

function envWithCompany(company) {
  return {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              sql, values,
              async all() {
                if (sql.includes("SELECT id, qualification_status")) return { results: company ? [company] : [] };
                return { results: [] };
              },
              async run() { return { success: true }; }
            };
          }
        };
      },
      async batch(statements) { return statements.map(() => ({ success: true })); }
    }
  };
}

test("SABI queue action marks an existing company as pending", async () => {
  let updateValues = null;
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              sql, values,
              async all() {
                if (sql.includes("SELECT id FROM companies")) return { results: [{ id: "c1" }] };
                if (sql.includes("SELECT id, qualification_status")) return { results: [{ id: "c1", qualification_status: "approved" }] };
                return { results: [] };
              },
              async run() { updateValues = values; return { success: true }; }
            };
          }
        };
      },
      async batch(statements) { return statements.map(() => ({ success: true })); }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/sabi-queue", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" }
  }), localEnv);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, company_id: "c1", contact_research_status: "sabi_pending" });
  assert.deepEqual(updateValues, ["c1"]);
});

test("commercial check is blocked before qualification approval", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/commercial-check", {
    method: "PATCH",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ customer_status: "no", contacted_status: "no", active_process_status: "no", commercial_status: "eligible" })
  }), envWithCompany({ id: "c1", qualification_status: "pending" }));
  assert.equal(response.status, 409);
});

test("current customers are automatically marked not_contact", async () => {
  let savedStatus = null;
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...values) { return { sql, values, async all() {
          if (sql.includes("SELECT id, qualification_status")) return { results: [{ id: "c1", qualification_status: "approved" }] };
          return { results: [] };
        } }; } };
      },
      async batch(statements) {
        savedStatus = statements[0].values[4];
        return statements.map(() => ({ success: true }));
      }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/commercial-check", {
    method: "PATCH",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ customer_status: "yes", contacted_status: "no", active_process_status: "no", commercial_status: "eligible" })
  }), localEnv);
  assert.equal(response.status, 200);
  assert.equal(savedStatus, "not_contact");
  assert.equal((await response.json()).commercial_status, "not_contact");
});

test("decision-maker research is allowed after qualification without a Dynamics gate", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/decision-makers", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ company_id: "c1", full_name: "Pessoa Teste" })
  }), envWithCompany({ id: "c1", qualification_status: "approved", commercial_status: "pending_review", customer_status: "unknown", active_process_status: "unknown" }));
  assert.equal(response.status, 201);
});

test("decision-maker can be registered before company qualification", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/decision-makers", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ company_id: "c1", full_name: "Pessoa ainda por qualificar" })
  }), envWithCompany({ id: "c1", qualification_status: "pending", commercial_status: "pending_review", customer_status: "unknown", active_process_status: "unknown" }));
  assert.equal(response.status, 201);
});

test("decision-maker research allowed only for explicitly eligible company", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/decision-makers", {
    method: "POST",
    headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ company_id: "c1", full_name: "Pessoa Teste", job_title: "Diretor" })
  }), envWithCompany({ id: "c1", qualification_status: "approved", commercial_status: "eligible", customer_status: "no", active_process_status: "no" }));
  assert.equal(response.status, 201);
});

test("company evidence endpoint reads paginated 12/24-month discovery contract history", async () => {
  const queriedSql = [];
  let queryCount = 0;
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        queriedSql.push(sql);
        const current = queryCount++;
        return {
          bind(...values) {
            return {
              async all() {
                if (current === 0) return { results: [{ id: "nif:501000000" }] };
                if (current === 1) return { results: [{
                  total_contracts: 3, awardee_contracts: 2, competitor_contracts: 1,
                  total_value: 12000, latest_date: "2026-10-01"
                }] };
                if (current === 2) return { results: [
                  { source_id: "base-1", participant_role: "awardee", publication_date: "2026-10-01", description: "Serviços A", cpv: "45000000-7", contracting_authority: "Instituto Público", contract_value: 4000, procedure_url: "https://www.base.gov.pt/" },
                  { source_id: "base-2", participant_role: "awardee", publication_date: "2026-09-01", description: "Serviços B", cpv: "45000000-7", contracting_authority: "Instituto Público", contract_value: 8000, procedure_url: "https://www.base.gov.pt/" },
                  { source_id: "base-3", participant_role: "competitor_confirmed", publication_date: "2026-08-01", description: "Serviços C", cpv: "45000000-7", contracting_authority: "Instituto Público", contract_value: null, procedure_url: "https://www.base.gov.pt/" }
                ] };
                if (current === 3) return { results: [{ cpv: "45000000-7", contracts: 3 }] };
                return { results: [{ contracting_authority: "Instituto Público", contracts: 3 }] };
              }
            };
          }
        };
      }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies/nif%3A501000000/procurements?months=12&limit=50&offset=0", {
    headers: { cookie: await adminCookie() }
  }), localEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.months, 12);
  assert.equal(data.summary.total_contracts, 3);
  assert.equal(data.summary.awardee_contracts, 2);
  assert.equal(data.summary.total_value, 12000);
  assert.equal(data.procurements.length, 3);
  assert.equal(data.has_more, false);
  assert.equal(data.procurements[0].cpv, "45000000-7");
  assert.equal(data.top_cpv[0].cpv, "45000000-7");
  assert.equal(data.top_authorities[0].contracting_authority, "Instituto Público");
  assert.ok(queriedSql[2].includes("FROM discovery_contracts"));
  assert.ok(queriedSql[2].includes("LIMIT ? OFFSET ?"));
});
test("company search accepts bounded filters", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies?q=construcao&qualification_status=approved&commercial_status=eligible", {
    headers: { cookie: await adminCookie() }
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).companies, []);
});

test("company search rejects invalid workflow filters", async () => {
  const response = await app.fetch(new Request("https://leadpilot.test/api/companies?commercial_status=send_to_crm", {
    headers: { cookie: await adminCookie() }
  }), env);
  assert.equal(response.status, 400);
});


test("LinkedIn company URL is stored only for a valid company profile URL", async () => {
  const cookie = await adminCookie();
  const localEnv = envWithCompany({ id: "c1", qualification_status: "approved" });
  const good = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/linkedin", {
    method: "PATCH", headers: { cookie, origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ status: "found", url: "https://www.linkedin.com/company/example/" })
  }), localEnv);
  assert.equal(good.status, 200);
  const bad = await app.fetch(new Request("https://leadpilot.test/api/companies/c1/linkedin", {
    method: "PATCH", headers: { cookie, origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ status: "found", url: "https://example.com/company/example" })
  }), localEnv);
  assert.equal(bad.status, 400);
});

test("SABI import accepts pending decision-maker records for approved companies", async () => {
  let batchSizes = [];
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...values) {
          return {
            async first() {
              if (sql.includes("FROM companies")) return { id: "c1", qualification_status: "approved" };
              if (sql.includes("FROM decision_makers")) return null;
              return null;
            },
            async run() { return { success: true }; },
            async all() { return { results: [] }; }
          };
        } };
      },
      async batch(statements) { batchSizes.push(statements.length); return statements.map(() => ({ success: true })); }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/sabi/import", {
    method: "POST", headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ records: [{ nif: "501000000", full_name: "Gestor Teste", job_title: "Administrador" }] })
  }), localEnv);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).imported, 1);
  assert.deepEqual(batchSizes, [1, 1]);
});

test("validating a decision-maker promotes the company to potential clients", async () => {
  let batchSize = 0;
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...values) {
          return {
            async first() {
              if (sql.includes("FROM decision_makers")) return { company_id: "c1", provider: "SABI" };
              if (sql.includes("FROM companies")) return { qualification_status: "approved" };
              return null;
            },
            async all() { return { results: [] }; },
            async run() { return { success: true }; }
          };
        } };
      },
      async batch(statements) { batchSize = statements.length; return statements.map(() => ({ success: true })); }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/decision-makers/abc123/review", {
    method: "PATCH", headers: { cookie: await adminCookie(), origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ review_status: "selected" })
  }), localEnv);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).promoted, true);
  assert.equal(batchSize, 3);
});


test("excluding a discovery profile creates or marks a rejected company", async () => {
  const cookie = await adminCookie();
  let batchStatements = [];
  const localEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { sql, bind(...values) { return { sql, values, async all() {
          if (sql.includes("SELECT name FROM discovery_profiles")) return { results: [{ name: "Empresa Excluída", source_url: "https://base.gov.pt", evidence_type: "awardee" }] };
          return { results: [] };
        } }; } };
      },
      async batch(statements) { batchStatements = statements; return statements.map(() => ({ success: true })); }
    }
  };
  const response = await app.fetch(new Request("https://leadpilot.test/api/discovery/disqualify", {
    method: "POST", headers: { cookie, origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ nif: "501000000", reason: "contacted_recently" })
  }), localEnv);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).disqualified, true);
  assert.equal(batchStatements.length, 3);
  assert.ok(batchStatements[1].sql.includes("qualification_status"));
  assert.ok(batchStatements[1].sql.includes("rejected_reason"));
  assert.ok(batchStatements[1].sql.includes("rejected_at"));
  assert.ok(batchStatements[1].values.includes("contacted_recently"));
  assert.ok(batchStatements[1].sql.includes("'rejected'"));
});


test("rejected archive endpoint filters by NIF, reason and rejection date", async () => {
 let captured="",bound=[];
 const localEnv={...env,DB:{prepare(sql){captured=sql;return{bind(...values){bound=values;return{async all(){return{results:[]}}}}}}}};
 const response=await app.fetch(new Request("https://leadpilot.test/api/rejected?nif=501000000&reason=current_customer&date=2026-12-07",{headers:{cookie:await adminCookie()}}),localEnv);
 assert.equal(response.status,200);
 assert.ok(captured.includes("rejected_reason"));
 assert.ok(captured.includes("rejected_at"));
 assert.deepEqual(bound,["501000000","%501000000%","current_customer","current_customer","2026-12-07","2026-12-07"]);
});
