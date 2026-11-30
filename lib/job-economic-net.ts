export const ECONOMIC_FIELDS = {
  owner_hours_hundredths: "Owner replacement hours",
  owner_rate_cents: "Owner replacement hourly rate",
  referral_cents: "Referral fee (actual or estimated)",
  overhead_cents: "Allocated overhead",
  rentals_cents: "Equipment rentals",
  materials_cents: "Materials",
  xactimate_cents: "Xactimate",
  fuel_cents: "Fuel",
  other_cents: "Other direct costs",
} as const;

type Field = keyof typeof ECONOMIC_FIELDS;
export const ECONOMIC_FIELD_NAMES = Object.keys(ECONOMIC_FIELDS) as Field[];
export type EconomicInputs = Record<Exclude<Field, "overhead_cents">, number> & { overhead_cents: number | null };

export const EMPTY_ECONOMIC_INPUTS: EconomicInputs = {
  owner_hours_hundredths: 0,
  owner_rate_cents: 0,
  referral_cents: 0,
  overhead_cents: null,
  rentals_cents: 0,
  materials_cents: 0,
  xactimate_cents: 0,
  fuel_cents: 0,
  other_cents: 0,
};

export function parseEconomicInputs(form: FormData): { values: EconomicInputs } | { error: string } {
  const values = { ...EMPTY_ECONOMIC_INPUTS };
  for (const name of ECONOMIC_FIELD_NAMES) {
    const [raw, ...extra] = form.getAll(name);
    const value = typeof raw === "string" && extra.length === 0 ? raw.trim() : null;
    if (value === "") continue;
    if (value == null || !/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) {
      return { error: `${ECONOMIC_FIELDS[name]} must be between 0 and 999,999.99 with at most two decimal places.` };
    }
    const [whole, fraction = ""] = value.split(".");
    values[name] = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  }
  return { values };
}

type Decimal = number | string;
type EquipmentRate = { daily_cost: Decimal | null };
export const DIRECT_COST_FIELDS = ["rentals_cents", "materials_cents", "xactimate_cents", "fuel_cents", "other_cents"] as const;
type DirectCostField = (typeof DIRECT_COST_FIELDS)[number];
export const JOB_COST_CATEGORIES = {
  materials: "materials_cents",
  fuel: "fuel_cents",
  rentals: "rentals_cents",
  xactimate: "xactimate_cents",
  other: "other_cents",
} as const satisfies Record<string, DirectCostField>;

export function isJobCostCategory(value: unknown): value is keyof typeof JOB_COST_CATEGORIES {
  return typeof value === "string" && Object.hasOwn(JOB_COST_CATEGORIES, value);
}

export type EconomicSources = {
  invoices: {
    status: string;
    line_items: { category: string | null; description: string; line_total: Decimal | null }[];
    payments: { amount: Decimal }[];
  }[];
  manualRevenue: Decimal | null;
  labor: { hours: Decimal; hourly_rate: Decimal; profileRole?: string | null }[];
  materials: { item?: string; cost_category?: string | null; quantity: Decimal; unit_cost: Decimal }[];
  subcontractors: { amount: Decimal }[];
  equipment: {
    deployed_at: string | null;
    retrieved_at: string | null;
    equipment: EquipmentRate | EquipmentRate[] | null;
  }[];
  defaultEquipmentRate: Decimal;
  asOf: number;
};

const hundredths = (amount: Decimal | null) => Math.round(Number(amount) * 100);
const multiplyHundredths = (units: number, rate: number) => Number((BigInt(units) * BigInt(rate) + BigInt(50)) / BigInt(100));
const scaledCost = (units: Decimal, rate: Decimal) => multiplyHundredths(hundredths(units), hundredths(rate));
const isTax = ({ category, description }: EconomicSources["invoices"][number]["line_items"][number]) =>
  /^(?:sales\s+)?tax(?:es)?$/i.test(category?.trim() ?? "") ||
  /^(?:material\s+)?sales\s+tax$/i.test(description.trim());

function directCostField({ item, cost_category }: EconomicSources["materials"][number]): DirectCostField {
  if (cost_category != null) return isJobCostCategory(cost_category) ? JOB_COST_CATEGORIES[cost_category] : "materials_cents";
  // Uncategorized historical rows still use the old label convention.
  const normalized = item?.trim().toLowerCase();
  const label = normalized?.split(":", 1)[0].trim();
  if (label === "equipment rental" || label === "equipment rentals" || label === "rental") return "rentals_cents";
  if (label === "xactimate") return "xactimate_cents";
  if (label === "fuel" || normalized === "fuel — job-site travel") return "fuel_cents";
  if (label === "other" || label === "vehicle insurance") return "other_cents";
  return "materials_cents";
}

export function calculateJobEconomicNet(sources: EconomicSources, inputs: EconomicInputs) {
  const validInvoices = sources.invoices.filter(({ status }) => status !== "void");
  const billed = validInvoices.filter(({ status }) => status !== "draft");
  const drafts = validInvoices.filter(({ status }) => status === "draft");
  const revenueSource: "billed" | "draft" | "manual" | null = billed.length ? "billed" : drafts.length ? "draft" : sources.manualRevenue == null ? null : "manual";
  const revenueCents = revenueSource === "manual" ? hundredths(sources.manualRevenue) : revenueSource === null ? null :
    (revenueSource === "billed" ? billed : drafts).reduce((sum, { line_items }) => sum + line_items.reduce(
      (subtotal, item) => subtotal + (isTax(item) ? 0 : hundredths(item.line_total)), 0,
    ), 0);
  // Voiding stops billing, but does not itself refund a recorded payment.
  const cashCents = sources.invoices.reduce((sum, { payments }) => sum + payments.reduce(
    (subtotal, { amount }) => subtotal + hundredths(amount), 0,
  ), 0);

  let laborCents = 0;
  let loggedOwnerCents = 0;
  for (const entry of sources.labor) {
    const cost = scaledCost(entry.hours, entry.hourly_rate);
    if (entry.profileRole === "owner") loggedOwnerCents += cost;
    else laborCents += cost;
  }
  const loggedDirectCents: Partial<Record<DirectCostField, number>> = {};
  for (const entry of sources.materials) {
    const field = directCostField(entry);
    loggedDirectCents[field] = (loggedDirectCents[field] ?? 0) + scaledCost(entry.quantity, entry.unit_cost);
  }
  const directCostsCents = Object.fromEntries(DIRECT_COST_FIELDS.map((field) => [field, loggedDirectCents[field] ?? inputs[field]])) as Record<DirectCostField, number>;
  const directTotalCents = DIRECT_COST_FIELDS.reduce((sum, field) => sum + directCostsCents[field], 0);
  const subcontractorCents = sources.subcontractors.reduce((sum, { amount }) => sum + hundredths(amount), 0);
  const equipmentCents = sources.equipment.reduce((sum, entry) => {
    if (!entry.deployed_at) return sum;
    const start = Date.parse(entry.deployed_at);
    const end = entry.retrieved_at ? Date.parse(entry.retrieved_at) : sources.asOf;
    const days = Math.max(0, end - start) / 86_400_000;
    const equipment = Array.isArray(entry.equipment) ? entry.equipment[0] : entry.equipment;
    return sum + Math.round(days * hundredths(equipment?.daily_cost ?? sources.defaultEquipmentRate));
  }, 0);
  const usesOwnerReplacement = inputs.owner_hours_hundredths > 0 && inputs.owner_rate_cents > 0;
  const ownerLaborCents = usesOwnerReplacement
    ? multiplyHundredths(inputs.owner_hours_hundredths, inputs.owner_rate_cents) : loggedOwnerCents;
  const totalCostsCents = laborCents + ownerLaborCents + directTotalCents + subcontractorCents + equipmentCents +
    inputs.referral_cents + (inputs.overhead_cents ?? 0);
  return {
    revenueSource, revenueCents, cashCents, laborCents, subcontractorCents, equipmentCents,
    ownerLaborCents, usesOwnerReplacement, loggedDirectCents, directCostsCents, totalCostsCents,
    netCents: revenueCents == null ? null : revenueCents - totalCostsCents,
    provisional: inputs.overhead_cents == null,
  };
}
