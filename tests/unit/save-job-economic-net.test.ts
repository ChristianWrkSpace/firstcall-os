import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveJobEconomicNet } from "@/app/actions/job-economic-net";
import { ECONOMIC_FIELD_NAMES } from "@/lib/job-economic-net";

const mocks = vi.hoisted(() => {
  const maybeSingle = vi.fn();
  const select = vi.fn(() => ({ maybeSingle }));
  const upsert = vi.fn(() => ({ select }));
  const from = vi.fn(() => ({ upsert }));
  return { from, upsert, select, maybeSingle, requirePermission: vi.fn(), session: vi.fn(async () => ({ from })), revalidatePath: vi.fn() };
});
vi.mock("@/lib/auth-helpers", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/supabase-server", () => ({ createServerSupabaseClient: mocks.session }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

const jobId = "a908cd10-077d-4bbc-82a9-f8aba7fcdbe5";
const expenses = () => {
  const data = new FormData();
  for (const name of ECONOMIC_FIELD_NAMES) data.set(name, "");
  data.set("fuel_cents", "15.52");
  data.set("overhead_cents", "0");
  return data;
};

describe("save job economic net", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({ user: { role: "manager" } });
    mocks.maybeSingle.mockResolvedValue({ data: { job_id: jobId }, error: null });
  });

  it("authorizes before opening the write path", async () => {
    mocks.requirePermission.mockResolvedValue({ error: "Denied" });
    expect(await saveJobEconomicNet(jobId, {}, expenses())).toEqual({ error: "Denied" });
    expect(mocks.requirePermission).toHaveBeenCalledWith("jobs.manage_economic_net");
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("rejects invalid job IDs and malformed values before writing", async () => {
    const invalid = expenses();
    invalid.set("fuel_cents", "5.123");
    expect(await saveJobEconomicNet("not-a-job", {}, expenses())).toHaveProperty("error");
    expect(await saveJobEconomicNet(jobId, {}, invalid)).toHaveProperty("error");
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("upserts only the current job's calculator inputs and refreshes the detail page", async () => {
    const form = expenses();
    form.set("job_id", "10bf0e0b-52fe-4381-9723-d88764c156db");
    form.set("net_profit", "999999");
    expect(await saveJobEconomicNet(jobId, {}, form)).toEqual({ ok: true });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("job_economic_inputs");
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      job_id: jobId, owner_hours_hundredths: 0, owner_rate_cents: 0, overhead_cents: 0, referral_cents: 0,
      rentals_cents: 0, materials_cents: 0, xactimate_cents: 0, fuel_cents: 1552, other_cents: 0,
    }, { onConflict: "job_id" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/jobs/${jobId}`);
  });

  it("does not report success if no saved row was returned", async () => {
    mocks.maybeSingle.mockResolvedValue({ error: null, data: null });
    expect(await saveJobEconomicNet(jobId, {}, expenses())).toHaveProperty("error");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
