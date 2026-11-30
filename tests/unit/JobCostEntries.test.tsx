// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import JobCostEntries from "@/app/(dashboard)/jobs/[id]/JobCostEntries";
import { logConsumable } from "@/app/actions/job-costs";

const { insert, from, revalidatePath } = vi.hoisted(() => {
  const insert = vi.fn(async () => ({ error: null }));
  return { insert, from: vi.fn(() => ({ insert })), revalidatePath: vi.fn() };
});
vi.mock("@/lib/auth-helpers", () => ({ getCurrentUser: vi.fn(async () => ({ id: "owner", role: "owner" })) }));
vi.mock("@/lib/supabase-server", () => ({ createServerSupabaseClient: vi.fn(async () => ({ from })) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("logs the chosen Fuel category independently of the item name", async () => {
  render(<JobCostEntries jobId="job-a" defaultHourlyRate={25} techs={[]} laborEntries={[]} consumableEntries={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "+ Log item" }));
  const category = screen.getByRole("combobox", { name: "Cost category" });
  expect(category).toHaveValue("materials");
  fireEvent.change(category, { target: { value: "fuel" } });
  const item = screen.getByPlaceholderText(/Pick or type/);
  fireEvent.change(item, { target: { value: "Diesel fuel" } });
  fireEvent.change(screen.getByPlaceholderText("qty"), { target: { value: "1" } });
  fireEvent.change(screen.getByPlaceholderText("$/unit"), { target: { value: "60" } });
  fireEvent.submit(item.closest("form")!);
  await waitFor(() => expect(revalidatePath).toHaveBeenCalledWith("/jobs/job-a"));
  expect(from).toHaveBeenCalledWith("consumables_used");
  expect(insert).toHaveBeenCalledWith({ job_id: "job-a", item: "Diesel fuel", cost_category: "fuel", quantity: 1, unit_cost: 60, notes: null });
});

it.each([[], ["invalid"], ["fuel", "materials"]])("rejects malformed category controls (%j)", async (...categories) => {
  const form = new FormData();
  form.set("job_id", "job-a");
  form.set("item", "Diesel fuel");
  form.set("quantity", "1");
  form.set("unit_cost", "60");
  for (const category of categories) form.append("cost_category", category);
  expect(await logConsumable(undefined, form)).toEqual({ error: "Select a valid cost category." });
  expect(insert).not.toHaveBeenCalled();
});
