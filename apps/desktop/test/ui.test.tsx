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
    await screen.findByText("Set env vars on Vercel", {}, { timeout: 8000 });
    fireEvent.click(screen.getByText("Run Ship check"));
    await screen.findByText("Tests and build pass", {}, { timeout: 12000 });
    expect(screen.getByText("No secrets in git")).toBeTruthy();
  });

  it("goes from ideas to a saved brief and its first step in the Idea Room", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByRole("button", { name: "Idea Room" }));
    fireEvent.change(await screen.findByLabelText("Idea 1"), { target: { value: "lecture notes Q&A" } });
    fireEvent.change(screen.getByLabelText("Idea 2"), { target: { value: "mess menu bot" } });
    fireEvent.click(screen.getByText("Compare"));
    await screen.findByText("Hostel mess menu bot", {}, { timeout: 3000 });
    // Scores are yours to change.
    fireEvent.click(screen.getByLabelText("Hostel mess menu bot effort 1"));
    await screen.findByText("scored by you");
    fireEvent.click(screen.getAllByText("Pick this")[0]!);
    await screen.findByText("Kill questions", {}, { timeout: 3000 });
    expect(screen.getByDisplayValue("Lecture notes Q&A")).toBeTruthy();
    fireEvent.click(screen.getByText("Save BRIEF.md"));
    await screen.findByText("Start: Upload page and PDF text extraction", {}, { timeout: 3000 });
  });

  it("answers Recap questions from the keyboard and saves notes only after", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByRole("button", { name: /^Recap/ }));
    await screen.findByText(/Why does POST \/ask check/, {}, { timeout: 3000 });
    expect((screen.getByText("Save to NOTES.md").closest("button") as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1" }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1" }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s" }));
    });
    await screen.findByText(/✓ Right\./);
    expect(screen.getByText(/✗ Not quite\./)).toBeTruthy();
    expect(screen.getByText(/Skipped\./)).toBeTruthy();
    const save = screen.getByText("Save to NOTES.md").closest("button") as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Saved to NOTES.md");
  });

  it("starts a sprint with a timer in the top bar, and switches the host on the Ship screen", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByText("Sprint"));
    fireEvent.click(await screen.findByText("Start sprint"));
    expect(await screen.findByRole("button", { name: /^Sprint: \d+h \d+m left/ })).toBeTruthy();
    fireEvent.click(screen.getByText("End sprint"));
    await screen.findByText("Sprint");

    fireEvent.click(screen.getByRole("button", { name: /^Ship/ }));
    // The earlier test linked a Vercel project, so the host is fixed until it is deleted there.
    const renderHost = (await screen.findByRole("radio", { name: "Render" })) as HTMLButtonElement;
    expect(renderHost.disabled).toBe(true);
    expect(screen.getByText(/Deploys to Vercel/)).toBeTruthy();
  });

  it("shows setup problems over the map and fixes one through a card", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    fireEvent.click(await screen.findByRole("button", { name: "Build map" }));
    fireEvent.click(await screen.findByText("Review →"));
    const row = (await screen.findByText("JavaScript packages")).closest(".shipitem") as HTMLElement;
    fireEvent.click(row.querySelector("button")!);
    await screen.findByText("Install packages (npm install)", { selector: ".card *" }).catch(() => undefined);
    await waitFor(() => expect(screen.getAllByText(/installs software or changes settings on your computer/).length).toBeGreaterThan(0));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    await waitFor(() => expect(screen.getByText("Installed.")).toBeTruthy(), { timeout: 3000 });
  });

  it("checks for an update, downloads it on a click and offers the restart; crash reports are readable before anything is sent", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    await screen.findByRole("button", { name: "Build map" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    const updates = document.querySelector('section[aria-label="Updates"]') as HTMLElement;
    expect(updates.textContent).toContain("you have 0.5.0");
    fireEvent.click(await screen.findByText("Check now"));
    await screen.findByText("Version 0.5.1 is available.");
    expect(screen.getByText("0.5.1 available")).toBeTruthy(); // top bar pill
    fireEvent.click(screen.getByText("Download"));
    await screen.findByText("Restart and install", undefined, { timeout: 3000 });
    expect(screen.getByText("Restart for 0.5.1")).toBeTruthy();

    const crashes = document.querySelector('section[aria-label="Crash reports"]') as HTMLElement;
    expect(crashes.textContent).toContain("Keep them here");
    expect(crashes.textContent).toContain("reports stay on this computer");
    fireEvent.click(await screen.findByText("Read"));
    const json = crashes.querySelector("pre.crash-json")!.textContent!;
    expect(JSON.parse(json)).toMatchObject({ where: "renderer", sent: false });
    fireEvent.click(screen.getByText("Delete"));
    await screen.findByText("No crashes saved.");
  });

  it("signs in with a GitHub code, buys Pro, and deletes the account only after the login is typed", async () => {
    render(<App />);
    const openBtn = screen.queryByText("Open a repo");
    if (openBtn) fireEvent.click(openBtn);
    await screen.findByRole("button", { name: "Build map" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByText("privacy notice"));
    expect(screen.getByLabelText("Privacy notice").textContent).toContain("never receives them");
    fireEvent.click(screen.getByText("Sign in with GitHub"));
    expect((await screen.findByLabelText("Code to type on GitHub")).textContent).toBe("WDJB-MJHT");
    await screen.findByText("dev-sample", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByText("Get Pro · INR (UPI or card)"));
    await screen.findByText("$7.42", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByText("Delete account"));
    const del = screen.getByText("Delete my account") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your GitHub login"), { target: { value: "dev-sample" } });
    expect(del.disabled).toBe(false);
    fireEvent.click(del);
    await screen.findByText("Sign in with GitHub");
  });
});

