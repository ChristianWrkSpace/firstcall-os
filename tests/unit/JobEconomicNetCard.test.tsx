// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import JobEconomicNetCard from "@/app/(dashboard)/jobs/[id]/JobEconomicNetCard";
import { calculateJobEconomicNet, EMPTY_ECONOMIC_INPUTS } from "@/lib/job-economic-net";

vi.mock("@/app/actions/job-economic-net", () => ({ saveJobEconomicNet: vi.fn(async () => ({ ok: true })) }));
afterEach(cleanup);

it("leads with profit and cash, and keeps the editor and breakdown collapsed", () => {
  const inputs = { ...EMPTY_ECONOMIC_INPUTS, fuel_cents: 1223 };
  const result = calculateJobEconomicNet({
    invoices: [], manualRevenue: 200, labor: [], materials: [], subcontractors: [],
    equipment: [], defaultEquipmentRate: 25, asOf: 0,
  }, inputs);
  render(<JobEconomicNetCard jobId="job-a" inputs={inputs} result={result}><p>Existing cost tools</p></JobEconomicNetCard>);
  expect(screen.getByText("Projected profit")).toBeVisible();
  expect(screen.getByText("$187.77")).toBeVisible();
  expect(screen.getByText("Cash received")).toBeVisible();
  expect(screen.getByText("Overhead not included.")).toBeVisible();
  const edit = screen.getByText("Edit costs");
  const disclosure = edit.closest("details")!;
  expect(disclosure).not.toHaveAttribute("open");
  expect(within(disclosure).getByLabelText("Fuel estimate")).not.toBeVisible();
  fireEvent.click(edit);
  expect(disclosure).toHaveAttribute("open");
  expect(within(disclosure).getByLabelText("Fuel estimate")).toHaveValue("12.23");
  expect(within(disclosure).getByText("Manual billing amount")).toBeVisible();
  expect(screen.getByText("Existing cost tools")).toBeVisible();
  expect(disclosure.querySelector("details")).toBeNull();
});
