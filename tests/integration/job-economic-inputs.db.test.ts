import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

const homebrew = process.platform === "darwin" ? "/opt/homebrew/bin/" : "";
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const profiles = [
  ["owner", true], ["manager", true], ["office", true], ["technician", true], ["owner", false],
] as const;
const profileId = (index: number) => `99999999-9999-4999-8999-99999999999${index}`;
let dataDir: string;
let socketDir: string;
let db: Client;
const connect = async () => {
  const connection = new Client({ host: socketDir, port: 5432, user: "postgres", password: "", database: "postgres", ssl: false });
  await connection.connect();
  return connection;
};

beforeAll(async () => {
  socketDir = mkdtempSync(join(tmpdir(), "jobnet-"));
  dataDir = join(socketDir, "data");
  const env = { ...process.env, LC_ALL: "C", LANG: "C" };
  execFileSync(`${homebrew}initdb`, ["-D", dataDir, "-A", "trust", "-U", "postgres", "--no-locale"], { stdio: "pipe", env });
  // Private Unix socket only. No environment-supplied DB endpoint or TCP listener.
  const log = join(socketDir, "postgres.log");
  try {
    execFileSync(`${homebrew}pg_ctl`, ["-D", dataDir, "-l", log, "-o", `-F -c listen_addresses= -k '${socketDir}' -p 5432`, "-w", "start"], { stdio: "pipe", env });
  } catch (error) {
    throw new Error(existsSync(log) ? readFileSync(log, "utf8") : String(error));
  }
  db = await connect();
  await db.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
    'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    create table public.jobs (id uuid primary key);
    create table public.profiles (id uuid primary key, role text, active boolean);
  `);
  const hardening = readFileSync("supabase/migrations/031_security_hardening.sql", "utf8");
  const helper = hardening.match(/create or replace function public\.current_user_role\(\)[\s\S]+?\$\$;/)?.[0];
  if (!helper) throw new Error("Active-role SQL helper unavailable");
  await db.query(helper);
  for (const [index, [role, active]] of profiles.entries()) {
    await db.query("insert into profiles values ($1, $2, $3)", [profileId(index), role, active]);
  }
  await db.query("insert into jobs values ($1), ($2)", [a, b]);
  const costTracking = readFileSync("supabase/migrations/025_cost_tracking.sql", "utf8");
  const consumables = costTracking.match(/create table if not exists public\.consumables_used \([\s\S]+?enable row level security;/)?.[0];
  if (!consumables) throw new Error("Consumables SQL unavailable");
  await db.query(consumables);
  const policySql = readFileSync("supabase/migrations/033_rls_storage_and_token_hardening.sql", "utf8");
  const policy = policySql.match(/create policy "backoffice access consumables"[\s\S]+?;/)?.[0];
  if (!policy) throw new Error("Consumables policy unavailable");
  await db.query(policy);
  await db.query("grant select, insert on public.consumables_used to authenticated");
  await db.query("insert into public.consumables_used(job_id, item, unit_cost) values ($1, 'Fuel — job-site travel', 45)", [a]);
  const sql = readFileSync("supabase/migrations/041_job_economic_inputs.sql", "utf8");
  await db.query(sql);
  await db.query(sql);
});

afterAll(async () => {
  await db?.end();
  if (!socketDir) return;
  try {
    if (existsSync(join(dataDir, "postmaster.pid"))) {
      execFileSync(`${homebrew}pg_ctl`, ["-D", dataDir, "-m", "fast", "-w", "stop"], { stdio: "pipe" });
    }
  } finally {
    rmSync(socketDir, { force: true, recursive: true });
  }
});

async function asRole(role: "authenticated" | "anon" | "service_role", id: string | null, run: (client: Client) => Promise<void>) {
  const client = await connect();
  try {
    await client.query(`set role ${role}`);
    if (id) await client.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await run(client);
  } finally {
    await client.end();
  }
}

const upsert = `insert into job_economic_inputs(job_id, overhead_cents, fuel_cents)
  values ($1, $2, $3) on conflict(job_id) do update set
  job_id = excluded.job_id, overhead_cents = excluded.overhead_cents, fuel_cents = excluded.fuel_cents
  returning job_id`;

it("preserves uncategorized rows, persists explicit fuel per job, and rejects invalid categories", async () => {
  const insert = "insert into consumables_used(job_id, item, unit_cost, cost_category) values ($1, $2, $3, $4)";
  await asRole("authenticated", profileId(0), async (client) => {
    await client.query(insert, [b, "Diesel fuel", 60, "fuel"]);
    await expect(client.query(insert, [b, "Invalid category", 10, "invalid"])).rejects.toMatchObject({ code: "23514" });
  });
  await asRole("authenticated", profileId(1), async (client) => {
    expect((await client.query("select job_id, item, unit_cost, cost_category from consumables_used order by job_id")).rows).toEqual([
      { job_id: a, item: "Fuel — job-site travel", unit_cost: "45.00", cost_category: null },
      { job_id: b, item: "Diesel fuel", unit_cost: "60.00", cost_category: "fuel" },
    ]);
  });
  await asRole("authenticated", profileId(3), async (client) => {
    await expect(client.query(insert, [b, "Diesel fuel", 60, "fuel"])).rejects.toMatchObject({ code: "42501" });
  });
});

it("persists one record per job across sessions, including zero and blank overhead", async () => {
  await asRole("authenticated", profileId(0), async (client) => {
    expect((await client.query(upsert, [a, null, 1223])).rows).toEqual([{ job_id: a }]);
    await client.query(upsert, [b, 0, 55]);
  });
  await asRole("authenticated", profileId(1), async (client) => {
    expect((await client.query("select overhead_cents, fuel_cents from job_economic_inputs order by job_id")).rows)
      .toEqual([{ overhead_cents: null, fuel_cents: 1223 }, { overhead_cents: 0, fuel_cents: 55 }]);
    await client.query(upsert, [a, 0, 2000]);
    expect((await client.query("select overhead_cents, fuel_cents from job_economic_inputs order by job_id")).rows)
      .toEqual([{ overhead_cents: 0, fuel_cents: 2000 }, { overhead_cents: 0, fuel_cents: 55 }]);
  });
});

it("fails closed for office, technician, inactive owner, anonymous, and missing profiles", async () => {
  await asRole("authenticated", profileId(0), async (client) => { await client.query(upsert, [a, null, 31]); });
  for (const index of [2, 3, 4, 5]) {
    await asRole("authenticated", profileId(index), async (client) => {
      expect((await client.query("select * from job_economic_inputs")).rows).toEqual([]);
      await expect(client.query(upsert, [a, 0, 44])).rejects.toMatchObject({ code: "42501" });
      expect((await client.query("update job_economic_inputs set fuel_cents = 44")).rowCount).toBe(0);
    });
  }
  await asRole("anon", null, async (client) => {
    await expect(client.query("select * from job_economic_inputs")).rejects.toMatchObject({ code: "42501" });
  });
});

it("rejects invalid values, orphaned inputs, and deletion by clients; backup role is read-only", async () => {
  await asRole("authenticated", profileId(0), async (client) => {
    await expect(client.query(upsert, [a, -1, 0])).rejects.toMatchObject({ code: "23514" });
    await expect(client.query(upsert, [a, 0, 100000000])).rejects.toMatchObject({ code: "23514" });
    await expect(client.query(upsert, [profileId(9), 0, 0])).rejects.toMatchObject({ code: "23503" });
    await expect(client.query("delete from job_economic_inputs")).rejects.toMatchObject({ code: "42501" });
  });
  await asRole("service_role", null, async (client) => {
    expect((await client.query("select job_id from job_economic_inputs order by job_id")).rows).toContainEqual({ job_id: a });
    await expect(client.query(upsert, [a, 0, 123])).rejects.toMatchObject({ code: "42501" });
  });
});
