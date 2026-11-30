import { describe, expect, it } from "vitest";
import { calculateJobEconomicNet, parseEconomicInputs, type EconomicSources } from "@/lib/job-economic-net";

const sources: EconomicSources = {
  invoices: [], manualRevenue: 1000,
  labor: [{ hours: 2.25, hourly_rate: 20 }],
  materials: [{ quantity: 1.25, unit_cost: 10.02 }],
  subcontractors: [{ amount: 50 }],
  equipment: [
    { deployed_at: "2026-01-01T00:00:00Z", retrieved_at: "2026-01-02T12:00:00Z", equipment: { daily_cost: 10 } },
    { deployed_at: "2026-01-03T00:00:00Z", retrieved_at: null, equipment: { daily_cost: null } },
  ],
  defaultEquipmentRate: 25,
  asOf: Date.parse("2026-01-04T00:00:00Z"),
};

function inputs(values: Record<string, string> = {}) {
  const form = new FormData();
  for (const name of ["owner_hours_hundredths", "owner_rate_cents", "referral_cents", "overhead_cents", "rentals_cents", "materials_cents", "xactimate_cents", "fuel_cents", "other_cents"]) {
    form.set(name, values[name] ?? "");
  }
  const parsed = parseEconomicInputs(form);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.values;
}

function invoice(status: string, line_total: number, collected = 0) {
  return {
    status,
    line_items: [
      { category: " services ", description: "Mitigation", line_total },
      { category: " SALES  TAX ", description: "Local charge", line_total: 88 },
      { category: "Tax", description: "State charge", line_total: 5 },
    ],
    payments: [{ amount: collected }],
  };
}

describe("job economic net", () => {
  it("uses non-draft, non-void invoice revenue excluding tax; cash is shown separately", () => {
    const result = calculateJobEconomicNet({
      ...sources, invoices: [invoice("partial", 600.02, 200), invoice("sent", 120), invoice("draft", 1000), invoice("void", 900, 80)],
    }, inputs());
    expect(result).toMatchObject({ revenueSource: "billed", revenueCents: 72002, cashCents: 28000 });
  });

  it("excludes historical tax descriptions under Other without excluding taxable work", () => {
    const result = calculateJobEconomicNet({ ...sources, invoices: [{
      status: "sent", payments: [], line_items: [
        { category: "Other", description: " Sales  Tax ", line_total: 40 },
        { category: "Other", description: "Material Sales Tax", line_total: 12 },
        { category: "Other", description: "Sales tax preparation fee", line_total: 5 },
        { category: "Services", description: "Taxable work", line_total: 100 },
      ],
    }] }, inputs());
    expect(result.revenueCents).toBe(10500);
  });

  it("falls back to a draft and then to the manual billing amount without adding them together", () => {
    expect(calculateJobEconomicNet({ ...sources, invoices: [invoice("draft", 500)] }, inputs())).toMatchObject({ revenueSource: "draft", revenueCents: 50000 });
    expect(calculateJobEconomicNet(sources, inputs())).toMatchObject({ revenueSource: "manual", revenueCents: 100000 });
    expect(calculateJobEconomicNet({ ...sources, manualRevenue: null }, inputs())).toMatchObject({ revenueCents: null, netCents: null });
  });

  it("deducts tracked, direct, and replacement costs once; blank overhead is provisional, explicit zero is not", () => {
    const entries = {
      owner_hours_hundredths: "1.50", owner_rate_cents: "40.50", referral_cents: "29.90",
      rentals_cents: "25", xactimate_cents: "10", fuel_cents: "31.11", other_cents: "5",
    };
    expect(calculateJobEconomicNet(sources, inputs(entries))).toMatchObject({
      laborCents: 4500, directCostsCents: { materials_cents: 1253, fuel_cents: 3111 }, subcontractorCents: 5000, equipmentCents: 4000,
      ownerLaborCents: 6075, totalCostsCents: 30929,
      netCents: 69071, provisional: true,
    });
    expect(calculateJobEconomicNet(sources, inputs({ ...entries, overhead_cents: "0" }))).toMatchObject({ netCents: 69071, provisional: false });
    expect(calculateJobEconomicNet(sources, inputs({ ...entries, overhead_cents: "800" }))).toMatchObject({ netCents: -10929, provisional: false });
  });
  it("uses logged assistant labor and categorized expenses without charging owner labor or flat van costs twice", () => {
    const result = calculateJobEconomicNet({
      ...sources,
      labor: [{ hours: 1, hourly_rate: 20, profileRole: "technician" }, { hours: 4, hourly_rate: 50, profileRole: "owner" }],
      materials: [
        { item: "Equipment rental: air scrubber", quantity: 2, unit_cost: 75 },
        { item: "Fuel", quantity: 1, unit_cost: 32.24 },
        { item: "Xactimate", quantity: 1, unit_cost: 12 },
        { item: "Screws", quantity: 1, unit_cost: 6.11 },
      ],
      equipment: [], subcontractors: [],
    }, inputs({ owner_hours_hundredths: "4", owner_rate_cents: "50", fuel_cents: "1" }));
    expect(result).toMatchObject({
      laborCents: 2000, ownerLaborCents: 20000,
      directCostsCents: { rentals_cents: 15000, fuel_cents: 3224, xactimate_cents: 1200, materials_cents: 611, other_cents: 0 },
      totalCostsCents: 42035,
    });
  });

  it("keeps logged owner labor until both replacement inputs are positive", () => {
    const withOwner = { ...sources, labor: [{ hours: 4, hourly_rate: 50, profileRole: "owner" }] };
    expect(calculateJobEconomicNet(withOwner, inputs())).toMatchObject({ ownerLaborCents: 20000, totalCostsCents: 30253 });
    expect(calculateJobEconomicNet(withOwner, inputs({ owner_hours_hundredths: "3" }))).toMatchObject({ ownerLaborCents: 20000, totalCostsCents: 30253 });
    expect(calculateJobEconomicNet(withOwner, inputs({ owner_hours_hundredths: "3", owner_rate_cents: "40" }))).toMatchObject({ ownerLaborCents: 12000, totalCostsCents: 22253 });
  });

  it.each(["Diesel fuel", "Receipt 238", "Other: fill-up"])("counts explicit Fuel labeled %s once instead of the estimate", (item) => {
    const materials = [{ item, cost_category: "fuel" as const, quantity: 1, unit_cost: 60 }];
    const result = calculateJobEconomicNet({ ...sources, labor: [], equipment: [], subcontractors: [], materials }, inputs({ fuel_cents: "60" }));
    expect(result).toMatchObject({ netCents: 94000, totalCostsCents: 6000, directCostsCents: { fuel_cents: 6000, materials_cents: 0, other_cents: 0 } });
  });

  it("uses the historical job-site travel label only for uncategorized entries", () => {
    const item = "Fuel — job-site travel";
    const materials = [
      { item, cost_category: null, quantity: 1, unit_cost: 45 },
      { item, cost_category: "materials" as const, quantity: 1, unit_cost: 10 },
      { item: "Fuel — filter", cost_category: null, quantity: 1, unit_cost: 5 },
    ];
    expect(calculateJobEconomicNet({ ...sources, materials }, inputs({ fuel_cents: "60" })).directCostsCents)
      .toMatchObject({ fuel_cents: 4500, materials_cents: 1500 });
  });

  it("uses a zero-dollar explicit Fuel entry instead of the estimate", () => {
    const materials = [{ item: "Covered by vendor", cost_category: "fuel" as const, quantity: 1, unit_cost: 0 }];
    expect(calculateJobEconomicNet({ ...sources, materials }, inputs({ fuel_cents: "60" })).loggedDirectCents)
      .toMatchObject({ fuel_cents: 0 });
  });

  it("uses logged amounts, including zero, instead of manual estimates for the same cost category", () => {
    const withFuel = { ...sources, materials: [{ item: "Fuel: covered by vendor", quantity: 1, unit_cost: 0 }] };
    expect(calculateJobEconomicNet(withFuel, inputs({ fuel_cents: "25", materials_cents: "10" })))
      .toMatchObject({ directCostsCents: { fuel_cents: 0, materials_cents: 1000 }, totalCostsCents: 14500 });
  });
});

describe("economic-net inputs", () => {
  it("parses exact hundredths and preserves unknown vs zero overhead", () => {
    expect(inputs({ owner_hours_hundredths: " 2.3 ", referral_cents: "0.01" })).toMatchObject({ owner_hours_hundredths: 230, referral_cents: 1, overhead_cents: null });
    expect(inputs({ overhead_cents: "0.00" }).overhead_cents).toBe(0);
  });

  it.each(["-1", "1.001", "Infinity", "1e2", "1000000", "1,000.00"])("rejects %s", (value) => {
    expect(() => inputs({ overhead_cents: value })).toThrow(/overhead/i);
  });

  it("rejects absent or repeated controls rather than clearing saved values", () => {
    const form = new FormData();
    expect(parseEconomicInputs(form)).toHaveProperty("error");
    form.append("owner_hours_hundredths", "2");
    form.append("owner_hours_hundredths", "3");
    expect(parseEconomicInputs(form)).toHaveProperty("error", expect.stringMatching(/owner .*hours/i));
  });
});
