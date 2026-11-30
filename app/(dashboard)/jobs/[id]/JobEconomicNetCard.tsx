"use client";

import { useActionState, useState, type ReactNode } from "react";
import { saveJobEconomicNet } from "@/app/actions/job-economic-net";
import { DIRECT_COST_FIELDS, ECONOMIC_FIELDS, ECONOMIC_FIELD_NAMES, type EconomicInputs, type calculateJobEconomicNet } from "@/lib/job-economic-net";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const format = (cents: number | null) => cents === null ? "—" : money.format(cents / 100);
const sourceLabels = { billed: "Billed invoices (before tax)", draft: "Draft invoices (before tax)", manual: "Manual billing amount" };
const directCostFields = new Set<keyof EconomicInputs>(DIRECT_COST_FIELDS);

export default function JobEconomicNetCard({ jobId, inputs, result, children }: {
  jobId: string;
  inputs: EconomicInputs;
  result: ReturnType<typeof calculateJobEconomicNet>;
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState(saveJobEconomicNet.bind(null, jobId), {});
  const [edits, setEdits] = useState<Partial<Record<keyof EconomicInputs, string>>>({});
  const [editedSinceSubmit, setEditedSinceSubmit] = useState(false);
  const costs = [
    ["Logged non-owner labor", result.laborCents],
    ["Subcontractors", result.subcontractorCents], ["Internal equipment", result.equipmentCents],
    [result.usesOwnerReplacement ? "Owner labor (replacement)" : "Owner labor (logged)", result.ownerLaborCents],
    ["Referral fee", inputs.referral_cents],
    ...DIRECT_COST_FIELDS.map((name) => {
      const source = result.loggedDirectCents[name] != null ? " (logged)" : inputs[name] > 0 ? " (estimate)" : "";
      return [`${ECONOMIC_FIELDS[name]}${source}`, result.directCostsCents[name]] as const;
    }),
    ["Overhead", inputs.overhead_cents],
    ["Total costs", result.totalCostsCents],
  ] as const;

  return (
    <div className="rounded-lg border border-edge2 bg-tint p-4">
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs text-ink-2">Projected profit</dt>
          <dd className="mt-0.5 break-words font-mono text-xl font-semibold text-ink">{format(result.netCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-2">Cash received</dt>
          <dd className="mt-0.5 break-words font-mono text-xl font-semibold text-ink">{format(result.cashCents)}</dd>
        </div>
      </dl>
      {result.provisional && <p className="mt-2 text-xs text-ink-2">Overhead not included.</p>}
      <details className="mt-2">
        <summary className="w-fit cursor-pointer py-1 text-xs font-medium text-info">Edit costs</summary>
        <div className="mt-3 space-y-4 border-t border-edge2 pt-3">
          <p className="text-xs text-ink-2">{result.revenueSource ? sourceLabels[result.revenueSource] : "No billing amount or invoice yet."}</p>
          <dl className="space-y-1 text-xs text-ink-2">
            <div className="flex justify-between gap-3 font-semibold">
              <dt>Projected revenue</dt><dd>{format(result.revenueCents)}</dd>
            </div>

            {costs.map(([label, amount]) => (
              <div key={label} className={`flex justify-between gap-3${label === "Total costs" ? " font-semibold" : ""}`}>
                <dt>{label}</dt><dd className="font-mono">{format(amount)}</dd>
              </div>
            ))}
          </dl>
          <form action={action} onSubmit={() => setEditedSinceSubmit(false)} className="space-y-3">
            <fieldset disabled={pending} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ECONOMIC_FIELD_NAMES.map((name) => (
                <label key={name} className="grid gap-1 text-xs text-ink-2">
                  {ECONOMIC_FIELDS[name]}{directCostFields.has(name) && " estimate"}
                  <input
                    name={name}
                    inputMode="decimal"
                    maxLength={9}
                    value={edits[name] ?? (inputs[name] === null ? "" : (inputs[name] / 100).toFixed(2))}
                    onChange={(event) => {
                      setEditedSinceSubmit(true);
                      setEdits({ ...edits, [name]: event.currentTarget.value });
                    }}
                    className="min-w-0 rounded-md border border-edge2 bg-shade px-2 py-1.5 text-sm text-ink"
                  />
                </label>
              ))}
            </fieldset>
            <p className="text-xs text-ink-2">Logged costs take priority over estimates in the same category. Enter both owner hours and rate to replace logged owner labor. No flat van charge is added. Include vehicle insurance in overhead only if not logged. Leave overhead blank if unknown, or enter 0 for none.</p>
            <button type="submit" disabled={pending} className="rounded-md bg-cta px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
              {pending ? "Saving…" : "Save costs"}
            </button>
            {state.error && <p role="alert" className="text-xs text-red-700">{state.error}</p>}
            {state.ok && !editedSinceSubmit && !pending && <p role="status" className="text-xs text-ink-2">Costs saved.</p>}
          </form>
          <div className="border-t border-edge2 pt-3">{children}</div>
        </div>
      </details>
    </div>
  );
}
