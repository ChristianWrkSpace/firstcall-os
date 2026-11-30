"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth-helpers";
import { parseEconomicInputs } from "@/lib/job-economic-net";
import { createServerSupabaseClient } from "@/lib/supabase-server";

type SaveResult = { error?: string; ok?: boolean };

export async function saveJobEconomicNet(jobId: string, _previous: SaveResult, form: FormData): Promise<SaveResult> {
  const auth = await requirePermission("jobs.manage_economic_net");
  if ("error" in auth) return { error: auth.error };
  if (typeof jobId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(jobId)) {
    return { error: "Invalid job." };
  }
  if (!(form instanceof FormData)) return { error: "Invalid costs." };
  const parsed = parseEconomicInputs(form);
  if ("error" in parsed) return parsed;

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.from("job_economic_inputs")
    .upsert({ job_id: jobId, ...parsed.values }, { onConflict: "job_id" })
    .select("job_id")
    .maybeSingle();
  if (error || !data) return { error: "Could not save costs for this job." };

  revalidatePath(`/jobs/${jobId}`);
  return { ok: true };
}
