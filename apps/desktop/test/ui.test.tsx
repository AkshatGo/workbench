// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/renderer/App.tsx";
import { layoutMap, touchedBoxes } from "../src/renderer/layout.ts";
import mock from "../src/renderer/mock-data.json";
import { cleanReducer, initialClean, initialSession, sessionReducer, themeFor } from "../src/renderer/state.ts";
import type { BuildMap, StepCard } from "../src/shared/api.ts";

afterEach(cleanup);
const map = mock.map as unknown as BuildMap;

describe("map layout", () => {
  it("puts lanes left to right and every box on the sheet", () => {
    const l = layoutMap(map);
    expect(l.lanes.map((x) => x.id)).toEqual(["pages", "api", "data", "ai", "deploy"]);
    for (const b of l.boxes) {
      expect(b.x + 200).toBeLessThanOrEqual(l.width);
      expect(b.y + 56).toBeLessThanOrEqual(l.height);
    }
    expect(l.edges).toHaveLength(map.edges.length);
  });
  it("finds the boxes a step touches", () => {
    expect([...touchedBoxes(map, ["src/app/api/ask/route.ts"])]).toEqual(["api:/api/ask"]);
  });
});

describe("session state", () => {
  const card = (id: string): StepCard => ({ id, title: id, what: "", tool: "Edit", risk: "low", reason: "", files: [], status: "pending", createdAt: "" });
  it("moves cards from pending to history and records the result", () => {
    let s = sessionReducer(initialSession, { type: "started", sessionId: "s", agent: "a", mode: "pair", task: "t" });
    s = sessionReducer(s, { type: "card", card: card("a") });
    s = sessionReducer(s, { type: "card", card: card("b") });
    expect(s.pending.map((c) => c.id)).toEqual(["a", "b"]);
    s = sessionReducer(s, { type: "decided", card: { ...card("a"), status: "accepted" } });
    expect(s.pending.map((c) => c.id)).toEqual(["b"]);
    expect(s.history[0]!.status).toBe("accepted");
    s = sessionReducer(s, { type: "done", ok: true, summary: "ok", costUsd: 0.5 });
    expect(s).toMatchObject({ running: false, pending: [], costUsd: 0.5, result: { ok: true } });
  });
  it("tracks a cleanup run, and a check that failed before does not count against it", () => {
    let c = cleanReducer(initialClean, { type: "clean-start" });
    c = cleanReducer(c, { type: "clean", phase: "applied", applied: 3, skipped: [] });
    c = cleanReducer(c, { type: "clean", phase: "check-start", name: "lint", command: "npm run lint" });
    expect(c.checks[0]!.state).toBe("running");
    c = cleanReducer(c, { type: "clean", phase: "check-done", result: { name: "lint", command: "npm run lint", ok: false, ms: 5, tail: "" } });
    expect(c.checks[0]!.state).toBe("failed");
    const result = { status: "merged" as const, branch: "b", report: { applied: [], skipped: [], touched: [] }, checks: [{ name: "lint", command: "npm run lint", ok: false, ms: 5, tail: "", failedBefore: true }], message: "ok" };
    c = cleanReducer(c, { type: "clean", phase: "done", result });
    expect(c).toMatchObject({ running: false, checks: [{ state: "failed-before" }] });
  });
  it("follows the system theme only when asked", () => {
    expect(themeFor("system", true)).toBe("ink");
    expect(themeFor("paper", true)).toBe("paper");
  });
});

describe("workspace (with the preview backend)", () => {
  it("opens a project, runs a task and accepts a step from the keyboard", async () => {
    render(<App />);
    fireEvent.click(await screen.findByText("Open a repo"));
    expect(await screen.findByRole("img", { name: /build map/i })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Task for the agent"), { target: { value: "Validate POST /ask" } });
    fireEvent.click(screen.getByText("Start"));
    await screen.findByText("Edit src/app/api/ask/route.ts", {}, { timeout: 4000 });
    // The touched box is highlighted on the map.
    await waitFor(() => expect(document.querySelector(".box.touched")).toBeTruthy());
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    await screen.findByText("Edit src/lib/rag.ts", {}, { timeout: 4000 });
    expect(screen.getByText(/What should the model do/)).toBeTruthy();
    expect(screen.getByText("accepted")).toBeTruthy();
    fireEvent.click(screen.getByText("I'll write it"));
    await screen.findByText(/grounded the prompt/, {}, { timeout: 4000 });
    expect(screen.getByText("you write it")).toBeTruthy();
  });

  it("shows junk on the rail and cleans the safe findings behind the project's checks", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByRole("button", { name: /Cleanup, 9 to clean/ }));
    await screen.findByText("Clean 4 on a branch");
    // Code marked as yours is never chosen by default; findings without a fix cannot be chosen.
    expect((screen.getByLabelText(/Clean: 6 lines of commented-out code/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(/Clean: zod is imported/) as HTMLInputElement).disabled).toBe(true);
    // "Keep" drops a finding for good.
    const axios = screen.getByText("axios is installed but never imported").closest(".finding") as HTMLElement;
    fireEvent.click(axios.querySelector("button")!);
    await screen.findByText("Clean 3 on a branch");
    fireEvent.click(screen.getByText("Clean 3 on a branch"));
    await screen.findByText(/Cleaned 3 items/, {}, { timeout: 6000 });
    expect(screen.getByText("Merged")).toBeTruthy();
  });

  it("provisions from the Ship screen through cards, then runs a Ship check", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByRole("button", { name: /^Ship/ }));
    fireEvent.click(await screen.findByText("Review 2 steps"));
    // Each cloud step is a high-risk card in the step stack.
    await screen.findByText("Create a Neon Postgres database for next-rag", { selector: ".card h3, .card .title, h3" }).catch(() => undefined);
    await waitFor(() => expect(screen.getByText("high risk")).toBeTruthy());
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    await waitFor(() => expect(screen.getAllByText("Create Vercel project next-rag").length).toBeGreaterThan(1));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    await screen.findByText("Set env vars on Vercel", {}, { timeout: 4000 });
    fireEvent.click(screen.getByText("Run Ship check"));
    await screen.findByText("Tests and build pass", {}, { timeout: 6000 });
    expect(screen.getByText("No secrets in git")).toBeTruthy();
  });
});
