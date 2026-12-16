import { useEffect, useRef, useState } from "react";
import type { AgentStatus, CardAnswer, Mode, StepCard, TimelineItem } from "../../shared/api.ts";
import type { SessionState } from "../state.ts";

interface Props {
  session: SessionState;
  agents: AgentStatus[];
  agent: string;
  mode: Mode;
  keySet: boolean;
  timeline: TimelineItem[];
  view: "steps" | "timeline";
  onView: (v: "steps" | "timeline") => void;
  onStart: (task: string) => void;
  onStop: () => void;
  onAnswer: (card: StepCard, a: CardAnswer) => void;
  onQuestion: (card: StepCard, text: string) => void;
  onUndo: (sha: string) => void;
  onOpenSettings: () => void;
}

const STATUS: Record<string, { text: string; cls: string }> = {
  accepted: { text: "accepted", cls: "mine" },
  auto: { text: "auto", cls: "" },
  rejected: { text: "rejected", cls: "" },
  denied: { text: "blocked", cls: "fail" },
  self: { text: "you write it", cls: "mine" },
  pending: { text: "waiting", cls: "agent" },
};

export function StepPanel(p: Props) {
  const current = p.session.pending[0] ?? null;
  return (
    <section className="steps" aria-label="Steps">
      <header>
        <div className="seg" role="tablist">
          <button role="tab" aria-pressed={p.view === "steps"} onClick={() => p.onView("steps")}>
            Steps
          </button>
          <button role="tab" aria-pressed={p.view === "timeline"} onClick={() => p.onView("timeline")}>
            Timeline
          </button>
        </div>
        <span className="grow" style={{ flex: 1 }} />
        {p.session.running && (
          <button className="btn" onClick={p.onStop}>
            Stop
          </button>
        )}
      </header>
      <div className="scroll">
        {p.view === "timeline" ? (
          <Timeline items={p.timeline} running={p.session.running} onUndo={p.onUndo} />
        ) : (
          <>
            {p.session.task && (
              <div>
                <div className="label">Task</div>
                <div>{p.session.task}</div>
              </div>
            )}
            {p.session.said && <div className="agent-say">{p.session.said}</div>}
            {current && <CardView key={current.id} card={current} mode={p.mode} onAnswer={p.onAnswer} onQuestion={p.onQuestion} />}
            {p.session.pending.length > 1 && <div className="dim">{p.session.pending.length - 1} more waiting</div>}
            {p.session.running && !current && <div className="dim">The agent is working… cards appear here before anything changes.</div>}
            {p.session.result && <div className={`banner ${p.session.result.ok ? "ok" : "fail"}`}>{p.session.result.summary}</div>}
            {p.session.history.length > 0 && (
              <div>
                <div className="label" style={{ marginBottom: 4 }}>
                  This session
                </div>
                {p.session.history.map((c) => (
                  <div className="hist" key={c.id} title={c.reason}>
                    <span className={`tag ${STATUS[c.status]?.cls ?? ""}`}>{STATUS[c.status]?.text ?? c.status}</span>
                    <span className="t">{c.title}</span>
                  </div>
                ))}
              </div>
            )}
            {!p.session.task && <EmptySteps keySet={p.keySet} agents={p.agents} agent={p.agent} onOpenSettings={p.onOpenSettings} />}
          </>
        )}
      </div>
      <Composer running={p.session.running} onStart={p.onStart} disabled={!canRun(p.agents, p.agent, p.keySet)} />
    </section>
  );
}

const canRun = (agents: AgentStatus[], id: string, keySet: boolean) => {
  const a = agents.find((x) => x.id === id);
  if (!a?.available) return false;
  return id === "claude-sdk" ? keySet : true;
};

function EmptySteps({ keySet, agents, agent, onOpenSettings }: { keySet: boolean; agents: AgentStatus[]; agent: string; onOpenSettings: () => void }) {
  const a = agents.find((x) => x.id === agent);
  return (
    <div className="dim" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <p style={{ margin: 0 }}>Describe one thing you want done. The agent proposes it as steps; nothing changes until you accept a step, and every accepted step can be undone.</p>
      {agent === "claude-sdk" && !keySet && (
        <div className="banner warn">
          The built-in agent needs your Anthropic API key.{" "}
          <button className="link" onClick={onOpenSettings}>
            Add it in Settings
          </button>
          , use Workbench Pro credits, or pick another agent at the top.
        </div>
      )}
      {a && !a.available && agent !== "claude-sdk" && <div className="banner warn">{a.name} is not ready: {a.detail}</div>}
    </div>
  );
}

function Composer({ running, onStart, disabled }: { running: boolean; onStart: (t: string) => void; disabled: boolean }) {
  const [task, setTask] = useState("");
  const submit = () => {
    if (task.trim() && !running && !disabled) {
      onStart(task.trim());
      setTask("");
    }
  };
  return (
    <div className="composer">
      <textarea
        className="field"
        rows={3}
        placeholder={running ? "A session is running." : "What should change? e.g. “Add rate limiting to POST /api/ask”"}
        value={task}
        disabled={running}
        onChange={(e) => setTask(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
        }}
        aria-label="Task for the agent"
      />
      <div className="row">
        <span className="grow dim" style={{ fontSize: 11 }}>
          Ctrl+Enter to start
        </span>
        <button className="btn primary" onClick={submit} disabled={running || disabled || !task.trim()}>
          Start
        </button>
      </div>
    </div>
  );
}

function CardView({ card, mode, onAnswer, onQuestion }: { card: StepCard; mode: Mode; onAnswer: Props["onAnswer"]; onQuestion: Props["onQuestion"] }) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<"ask" | "reject" | null>(null);
  const [note, setNote] = useState("");
  const [answer, setAnswer] = useState("");
  const [draft, setDraft] = useState(() => proposedText(card));
  const editable = proposedText(card) !== null;
  const ref = useRef<HTMLElement>(null);

  // Keyboard: A accept, E edit, R reject, W write it yourself, ? ask.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "a") accept();
      else if (k === "e" && editable) setEditing(true);
      else if (k === "r") setAsking("reject");
      else if (k === "w") onAnswer(card, { kind: "self" });
      else if (k === "?") setAsking("ask");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const accept = () => {
    if (card.question && answer.trim()) onQuestion(card, answer);
    onAnswer(card, { kind: "accept" });
  };

  return (
    <article className="card current" ref={ref} aria-label={`Step: ${card.title}`}>
      <div className="head">
        <span className="tag agent">Step</span>
        <span className="mono dim" style={{ fontSize: 11 }}>
          {card.id}
        </span>
        <span style={{ flex: 1 }} />
        {card.owned && <span className="tag mine">yours</span>}
        {card.keyStep && <span className="tag">{card.keyStep}</span>}
        <span className={`tag ${card.risk === "high" ? "fail" : card.risk === "medium" ? "warn" : ""}`}>{card.risk} risk</span>
      </div>
      <div className="body">
        <div className="title">{card.title}</div>
        <div>{card.what}</div>
        <div className="why">Why it needs you: {card.reason}.</div>
        {card.files.length > 0 && (
          <div className="files">
            {card.files.map((f) => (
              <span key={f}>{f}</span>
            ))}
          </div>
        )}
        {mode === "pair" && card.question && (
          <div className="question">
            <span className="label">Quick check · optional</span>
            <span>{card.question}</span>
            <input className="field" placeholder="Optional. Leave blank to skip." value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label="Answer to the question" />
          </div>
        )}
        {editing ? (
          <textarea className="field mono" rows={14} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} aria-label="Your version of this change" style={{ fontSize: 12 }} />
        ) : (
          card.preview && <Diff text={card.preview} wrap={card.tool === "Provision" || card.tool === "Deploy"} />
        )}
        {asking && (
          <div className="question">
            <span className="label">{asking === "ask" ? "Ask the agent about this step" : "Why reject? (optional; the agent reads this)"}</span>
            <textarea className="field" rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
      </div>
      <div className="actions">
        {editing ? (
          <>
            <button className="btn primary" onClick={() => onAnswer(card, { kind: "edit", input: card.tool === "Edit" ? { new_string: draft ?? "" } : { content: draft ?? "" } })}>
              Apply my version
            </button>
            <button className="btn ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </>
        ) : asking ? (
          <>
            <button
              className="btn primary"
              onClick={() =>
                onAnswer(card, {
                  kind: "reject",
                  note: asking === "ask" ? `Question from the developer, answer it and propose the step again: ${note}` : note || undefined,
                })
              }
              disabled={asking === "ask" && !note.trim()}
            >
              {asking === "ask" ? "Send question" : "Reject"}
            </button>
            <button className="btn ghost" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" onClick={accept}>
              Accept <span className="key">A</span>
            </button>
            {editable && (
              <button className="btn" onClick={() => setEditing(true)}>
                Edit <span className="key">E</span>
              </button>
            )}
            <button className="btn" onClick={() => setAsking("ask")}>
              Ask <span className="key">?</span>
            </button>
            <button className="btn" onClick={() => setAsking("reject")}>
              Reject <span className="key">R</span>
            </button>
            <button className="btn" onClick={() => onAnswer(card, { kind: "self" })} title="Take this step yourself; the agent moves on">
              I'll write it <span className="key">W</span>
            </button>
          </>
        )}
      </div>
    </article>
  );
}

/** The new text a step proposes, if the developer can edit it before accepting. */
function proposedText(card: StepCard): string | null {
  return typeof card.proposed === "string" ? card.proposed : null;
}

export function Diff({ text, wrap }: { text: string; wrap?: boolean }) {
  return (
    <pre className={`diff${wrap ? " wrap" : ""}`} aria-label="Proposed change">
      {text.split("\n").map((l, i) => {
        const cls = l.startsWith("+++") || l.startsWith("---") || l.startsWith("$") ? "meta" : l.startsWith("@@") ? "hunk" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "";
        return (
          <div key={i} className={cls}>
            {l || " "}
          </div>
        );
      })}
    </pre>
  );
}

function Timeline({ items, running, onUndo }: { items: TimelineItem[]; running: boolean; onUndo: (sha: string) => void }) {
  if (!items.length) return <div className="dim">No Workbench steps in this repo yet. Each session you finish adds one entry here, and any entry can be undone.</div>;
  return (
    <div className="timeline">
      {items.map((t) => (
        <div className="item" key={t.sha}>
          <span className="dot" />
          <span className="t" title={t.title}>
            {t.title.replace(/^Workbench: /, "")}
            <br />
            <span className="mono dim" style={{ fontSize: 11 }}>
              {t.sha.slice(0, 8)} · {new Date(t.date).toLocaleString()}
            </span>
          </span>
          {t.stepId ? (
            <button className="btn ghost" disabled={running} onClick={() => onUndo(t.sha)} title="Adds a revert commit; history is kept">
              Undo
            </button>
          ) : (
            <span />
          )}
        </div>
      ))}
    </div>
  );
}
