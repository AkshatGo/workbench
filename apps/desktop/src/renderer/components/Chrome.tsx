import type { AgentStatus, BuildMap, Mode, ProjectInfo } from "../../shared/api.ts";
import { IconClean, IconIdea, IconMap, IconRecap, IconShip, IconMoon, IconSettings, IconSteps, IconSun, IconTimeline, Mark } from "./Icons.tsx";

export type MainView = "map" | "idea" | "clean" | "ship" | "recap";

interface RailProps {
  view: string;
  onView: (v: "steps" | "timeline") => void;
  main: MainView;
  onMain: (m: MainView) => void;
  /** A finished session waits for its recap. */
  recapDue: boolean;
  pending: number;
  /** Findings worth cleaning; null while the first scan runs. */
  junk: number | null;
  /** Ship check failures from the last run; null before the first. */
  shipFails: number | null;
  onSettings: () => void;
  onHome: () => void;
}

export function Rail({ view, onView, main, onMain, pending, junk, shipFails, recapDue, onSettings, onHome }: RailProps) {
  return (
    <nav className="rail" aria-label="Workbench">
      <button className="mark" onClick={onHome} title="Home" aria-label="Home" style={{ border: 0 }}>
        <Mark size={24} />
      </button>
      <button aria-current={main === "map" ? "page" : undefined} onClick={() => onMain("map")} title="Build map" aria-label="Build map">
        <IconMap />
      </button>
      <button aria-current={main === "idea" ? "page" : undefined} onClick={() => onMain("idea")} title="Idea Room: what to build next" aria-label="Idea Room">
        <IconIdea />
      </button>
      <button aria-current={main === "clean" ? "page" : undefined} onClick={() => onMain("clean")} title={junk ? `Cleanup: ${junk} to clean` : "Cleanup"} aria-label={junk ? `Cleanup, ${junk} to clean` : "Cleanup"}>
        <IconClean />
        {!!junk && (
          <span className="count" style={{ color: "var(--warn)" }}>
            {junk}
          </span>
        )}
      </button>
      <button aria-current={main === "ship" ? "page" : undefined} onClick={() => onMain("ship")} title={shipFails ? `Ship: ${shipFails} to fix` : "Ship: infra, checks, deploy"} aria-label={shipFails ? `Ship, ${shipFails} to fix` : "Ship"}>
        <IconShip />
        {!!shipFails && (
          <span className="count" style={{ color: "var(--fail)" }}>
            {shipFails}
          </span>
        )}
      </button>
      <button aria-current={main === "recap" ? "page" : undefined} onClick={() => onMain("recap")} title={recapDue ? "Recap: your last session is ready" : "Recap"} aria-label={recapDue ? "Recap, ready" : "Recap"}>
        <IconRecap />
        {recapDue && (
          <span className="count" style={{ color: "var(--mine)" }}>
            1
          </span>
        )}
      </button>
      <button aria-current={view === "steps" ? "page" : undefined} onClick={() => onView("steps")} title="Steps" aria-label="Steps">
        <IconSteps />
        {pending > 0 && (
          <span className="count" style={{ color: "var(--agent)" }}>
            {pending}
          </span>
        )}
      </button>
      <button aria-current={view === "timeline" ? "page" : undefined} onClick={() => onView("timeline")} title="Timeline" aria-label="Timeline">
        <IconTimeline />
      </button>
      <span className="spacer" />
      <button onClick={onSettings} title="Settings" aria-label="Settings">
        <IconSettings />
      </button>
    </nav>
  );
}

interface TopProps {
  project: ProjectInfo;
  map: BuildMap | null;
  mode: Mode;
  onMode: (m: Mode) => void;
  agents: AgentStatus[];
  agent: string;
  onAgent: (a: string) => void;
  costUsd: number;
  budgetUsd: number;
  running: boolean;
  theme: "paper" | "ink";
  onTheme: () => void;
  /** The sprint pill and its panel. */
  sprint?: React.ReactNode;
  /** Shown only when an update is waiting. */
  update?: React.ReactNode;
}

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "pilot", label: "Pilot", hint: "Fast: low-risk edits go through on their own; you review the rest" },
  { id: "pair", label: "Pair", hint: "Review every step, with a quick check on key steps (auth, data model, prompts)" },
  { id: "learn", label: "Learn", hint: "The agent leaves the important decisions for you to write" },
];

export function TopBar(p: TopProps) {
  const over = p.costUsd > p.budgetUsd * 0.8;
  return (
    <header className="top">
      <span className="name">{p.project.name}</span>
      <span className="mono dim" style={{ fontSize: 12 }}>
        {p.project.branch}
        {!p.project.clean && !p.running ? " · uncommitted changes" : ""}
      </span>
      {p.map?.languages.map((l) => (
        <span key={l} className="tag">
          {l === "javascript" ? "JS" : "PY"}
        </span>
      ))}
      <span className="grow" />
      {p.update}
      <div className="seg" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button key={m.id} role="radio" aria-checked={p.mode === m.id} aria-pressed={p.mode === m.id} title={m.hint} disabled={p.running} onClick={() => p.onMode(m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      {p.sprint}
      <select aria-label="Agent" value={p.agent} disabled={p.running} onChange={(e) => p.onAgent(e.target.value)}>
        {p.agents.map((a) => (
          <option key={a.id} value={a.id} disabled={!a.available}>
            {a.name}
            {a.available ? "" : a.id === "claude-sdk" ? " (needs API key)" : " (not installed)"}
          </option>
        ))}
      </select>
      <span className={`cost${over ? " over" : ""}`} title="Estimated spend this session / your budget">
        ${p.costUsd.toFixed(2)} / ${p.budgetUsd.toFixed(2)}
      </span>
      <button className="btn ghost" onClick={p.onTheme} aria-label={`Switch to ${p.theme === "paper" ? "Ink" : "Paper"} theme`} title="Theme">
        {p.theme === "paper" ? <IconMoon size={16} /> : <IconSun size={16} />}
      </button>
    </header>
  );
}

export function Drawer({ log, open, onToggle }: { log: { kind: string; text: string }[]; open: boolean; onToggle: () => void }) {
  return (
    <section className="drawer" aria-label="Agent output">
      <header>
        <button className="btn ghost" onClick={onToggle} aria-expanded={open}>
          {open ? "▾" : "▸"} <span className="label">Agent output</span>
        </button>
        <span className="dim mono" style={{ fontSize: 11 }}>
          {log.length ? `${log.length} lines` : "quiet"}
        </span>
      </header>
      {open && (
        <pre>
          {log.map((l, i) => (
            <span key={i} style={{ color: l.kind === "err" ? "var(--fail)" : l.kind === "say" ? "var(--ink)" : undefined }}>
              {l.kind === "say" ? "● " : l.kind === "sys" ? "— " : ""}
              {l.text}
              {l.text.endsWith("\n") ? "" : "\n"}
            </span>
          ))}
        </pre>
      )}
    </section>
  );
}
