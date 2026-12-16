import type { AgentStatus } from "../../shared/api.ts";
import { IconFolder, Mark } from "./Icons.tsx";

interface Props {
  recent: string[];
  agents: AgentStatus[];
  keySet: boolean;
  onPick: () => void;
  onOpen: (root: string) => void;
  onSettings: () => void;
  onIdea: () => void;
  /** An Idea Room in progress, to pick up where it stopped. */
  ideaTitle?: string | null;
  /** The toolchain doctor's panel for this machine. */
  doctor?: React.ReactNode;
}

export function Home({ recent, agents, keySet, onPick, onOpen, onSettings, onIdea, ideaTitle, doctor }: Props) {
  const ready = agents.filter((a) => a.available);
  return (
    <main className="home">
      <div className="sheet">
        <div className="titleblock">
          <div style={{ display: "flex", gap: 14, alignItems: "flex-end" }}>
            <Mark size={40} />
            <div>
              <h1>Workbench</h1>
              <div className="dim" style={{ marginTop: 6 }}>
                Build with any AI agent. Understand everything that lands.
              </div>
            </div>
          </div>
          <span className="label">sheet 1 of 1 · v0.0.1</span>
        </div>

        <button className="start" onClick={onPick}>
          <span className="label">Start</span>
          <span className="h">Open a repo</span>
          <span className="dim">Any git project, JavaScript or Python. Workbench maps it first, then you build in steps you can undo.</span>
        </button>

        <button className="start" onClick={onIdea}>
          <span className="label">Or</span>
          <span className="h">{ideaTitle ? `Continue: ${ideaTitle}` : "Start from an idea"}</span>
          <span className="dim">Not sure what to build? 20 minutes: your time and skills, up to three ideas compared, then a brief and a first slice.</span>
        </button>

        <section className="panel" style={{ gridColumn: "1 / -1" }}>
          <header>
            <span className="label">Recent</span>
          </header>
          <div className="content">
            {recent.length === 0 && <span className="dim">Projects you open show up here.</span>}
            {recent.map((r) => (
              <div className="list-row" key={r}>
                <IconFolder size={16} />
                <span className="grow mono" title={r}>
                  {r}
                </span>
                <button className="btn ghost" onClick={() => onOpen(r)}>
                  Open
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="panel" style={{ gridColumn: "1 / -1" }}>
          <header>
            <span className="label">Agents</span>
            <span style={{ flex: 1 }} />
            <button className="btn ghost" onClick={onSettings}>
              Settings
            </button>
          </header>
          <div className="content">
            <div className="list-row">
              <span className={`tag ${keySet ? "mine" : "warn"}`}>{keySet ? "ok" : "needed"}</span>
              <span className="grow">Anthropic API key for the built-in agent {keySet ? "is in your OS keychain" : "is not set"}</span>
            </div>
            {agents.map((a) => (
              <div className="list-row" key={a.id}>
                <span className={`tag ${a.available ? "mine" : ""}`}>{a.available ? "ready" : "absent"}</span>
                <span className="grow">
                  {a.name}
                  <span className="dim"> · {a.control === "tool" ? "approves every tool call" : a.control === "tool+diff" ? "approves tool calls and reviews the diff" : "reviews the diff"}</span>
                </span>
                <span className="mono dim" style={{ fontSize: 11 }}>
                  {a.version ?? (a.available ? "" : a.id === "claude-sdk" ? "needs API key" : "not installed")}
                </span>
              </div>
            ))}
            <div className="dim" style={{ fontSize: 12 }}>
              {ready.length} of {agents.length} agents ready. Any CLI agent works: add your own command in ~/.workbench/config.json.
            </div>
          </div>
        </section>
        {doctor && <div style={{ gridColumn: "1 / -1" }}>{doctor}</div>}
      </div>
    </main>
  );
}
