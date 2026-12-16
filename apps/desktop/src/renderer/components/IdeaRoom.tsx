import { useEffect, useState } from "react";
import type { Brief, Candidate, IdeaRoomState, Profile, SliceStep } from "../../shared/api.ts";

interface Props {
  room: IdeaRoomState | null;
  /** A project is open: the room asks "what next?" and saves BRIEF.md into it. */
  inProject: boolean;
  busy: boolean;
  onCompare: (input: { profile: Profile; ideas: string[]; existing: boolean }) => Promise<void>;
  onRescore: (id: string, s: { value?: number; effort?: number }) => void;
  onPick: (id: string) => Promise<void>;
  onEdit: (patch: Partial<Brief>) => void;
  onSave: () => Promise<void>;
  onNewProject: () => Promise<void>;
  onReset: () => void;
  onStartStep?: (step: SliceStep) => void;
  onClose?: () => void;
}

const PHASES = ["intake", "compare", "brief", "saved"] as const;
const PHASE_LABEL = { intake: "you", compare: "compare", brief: "brief", saved: "build" } as const;

/** Minutes left in the timebox, ticking once a second. */
function useMinutesLeft(room: IdeaRoomState | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!room) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [room]);
  if (!room) return null;
  return Math.ceil(room.timeboxMinutes - (now - Date.parse(room.startedAt)) / 60_000);
}

export function IdeaRoom(p: Props) {
  const left = useMinutesLeft(p.room);
  const phase = p.room?.phase ?? "intake";
  return (
    <div className="ship idea" aria-label="Idea Room">
      <header className="cleanup-head">
        <div>
          <h2>Idea Room</h2>
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            {p.inProject ? "What to build next, in about 20 minutes." : "From a rough idea to a first slice you can build today, in about 20 minutes."}
          </div>
        </div>
        <span style={{ flex: 1 }} />
        <div className="q-steps" aria-label="Progress">
          {PHASES.map((ph) => {
            const at = PHASES.indexOf(phase);
            const me = PHASES.indexOf(ph);
            return (
              <span key={ph} className={`q-step ${me < at ? "passed" : me === at ? "running" : ""}`}>
                <i>{me < at ? "✓" : me === at ? "●" : "·"}</i> {PHASE_LABEL[ph]}
              </span>
            );
          })}
        </div>
        {left !== null && (
          <span className={`tag${left <= 0 ? " warn" : ""}`} title="The Idea Room is timeboxed so the idea doesn't eat the build time" aria-label="Time left in the Idea Room">
            {left > 0 ? `${left} min left` : "over time: pick one"}
          </span>
        )}
        {p.room && (
          <button className="btn ghost" onClick={p.onReset} disabled={p.busy}>
            Start over
          </button>
        )}
        {p.onClose && (
          <button className="btn ghost" onClick={p.onClose}>
            Close
          </button>
        )}
      </header>
      {phase === "intake" && <Intake inProject={p.inProject} busy={p.busy} onCompare={p.onCompare} initial={p.room?.profile} />}
      {phase === "compare" && p.room && <Compare room={p.room} busy={p.busy} onRescore={p.onRescore} onPick={p.onPick} />}
      {(phase === "brief" || phase === "saved") && p.room?.brief && (
        <BriefView brief={p.room.brief} saved={phase === "saved"} inProject={p.inProject} busy={p.busy} onEdit={p.onEdit} onSave={p.onSave} onNewProject={p.onNewProject} onStartStep={p.onStartStep} />
      )}
    </div>
  );
}

function Intake({ inProject, busy, onCompare, initial }: { inProject: boolean; busy: boolean; onCompare: Props["onCompare"]; initial?: Profile }) {
  const [hours, setHours] = useState(String(initial?.hours ?? 6));
  const [skills, setSkills] = useState(initial?.skills ?? "");
  const [stack, setStack] = useState<Profile["stack"]>(initial?.stack ?? "either");
  const [ideas, setIdeas] = useState(["", "", ""]);
  const [deadline, setDeadline] = useState("");
  const list = ideas.map((i) => i.trim()).filter(Boolean);
  const h = Number(hours);
  const ok = h > 0 && h <= 200 && (list.length > 0 || inProject);
  return (
    <form
      className="ship-grid"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        void onCompare({ profile: { hours: h, skills: skills.trim(), stack, ...(deadline ? { deadline: new Date(deadline).toISOString() } : {}) }, ideas: list, existing: inProject });
      }}
    >
      <div className="ship-col">
        <Section label="1 · Time">
          <label className="formrow">
            <span>Hours until the first slice should work</span>
            <input className="field num" type="number" min={1} max={200} value={hours} onChange={(e) => setHours(e.target.value)} aria-label="Hours" />
          </label>
          <label className="formrow">
            <span>
              Hard deadline <span className="dim">(optional)</span>
            </span>
            <input className="field" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} aria-label="Deadline" />
          </label>
        </Section>
        <Section label="2 · Skills and stack">
          <input className="field" placeholder="What you're comfortable with: React, a bit of SQL…" value={skills} onChange={(e) => setSkills(e.target.value)} aria-label="Skills" />
          <div className="seg" role="radiogroup" aria-label="Stack">
            {(["javascript", "python", "either"] as const).map((s) => (
              <button type="button" key={s} role="radio" aria-checked={stack === s} aria-pressed={stack === s} onClick={() => setStack(s)}>
                {s === "javascript" ? "JavaScript" : s === "python" ? "Python" : "Either"}
              </button>
            ))}
          </div>
        </Section>
      </div>
      <div className="ship-col">
        <Section label={inProject ? "3 · Ideas for what's next (optional)" : "3 · Up to three ideas"}>
          {ideas.map((v, i) => (
            <input key={i} className="field" placeholder={i === 0 ? (inProject ? "Leave empty and Workbench suggests from the code" : "One line each, rough is fine") : ""} value={v} onChange={(e) => setIdeas(ideas.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Idea ${i + 1}`} />
          ))}
          <div className="row">
            <button className="btn primary" disabled={!ok || busy}>
              {busy ? "Scoring…" : "Compare"}
            </button>
            <span className="dim" style={{ fontSize: "var(--fs-s)" }}>
              Workbench scores each on value and effort. You can change any score, and you pick.
            </span>
          </div>
        </Section>
      </div>
    </form>
  );
}

function Dots({ label, value, onChange, tone }: { label: string; value: number; onChange: (n: number) => void; tone: "mine" | "warn" }) {
  return (
    <span className="dots" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${label} ${n}`} className={n <= value ? `on ${tone}` : ""} onClick={() => onChange(n)} />
      ))}
    </span>
  );
}

function Compare({ room, busy, onRescore, onPick }: { room: IdeaRoomState; busy: boolean; onRescore: Props["onRescore"]; onPick: Props["onPick"] }) {
  const best = [...room.candidates].sort((a, b) => b.value - b.effort - (a.value - a.effort))[0];
  return (
    <div className="ship-grid">
      <div className="ship-col" style={{ gridColumn: "1 / -1" }}>
        <Section label="Compare" note={`${room.profile.hours}h · ${room.profile.stack}`}>
          <div className="dim" style={{ fontSize: "var(--fs-s)", marginBottom: 6 }}>
            Value: how much it matters to the people it is for. Effort: how much work the first slice is in your hours. Click a dot to change a score.
          </div>
          <div className="ideas">
            {room.candidates.map((c: Candidate) => (
              <article key={c.id} className={`ideacard${c.id === best?.id ? " best" : ""}`}>
                <div className="title">{c.title}</div>
                <div className="evidence">{c.pitch}</div>
                <div className="meta">for {c.forWho}</div>
                <div className="score">
                  <span className="label">value</span>
                  <Dots label={`${c.title} value`} value={c.value} tone="mine" onChange={(n) => onRescore(c.id, { value: n })} />
                </div>
                <div className="score">
                  <span className="label">effort</span>
                  <Dots label={`${c.title} effort`} value={c.effort} tone="warn" onChange={(n) => onRescore(c.id, { effort: n })} />
                </div>
                <div className="evidence">{c.why}</div>
                <div className="evidence">
                  <span className="label">risk</span> {c.risk}
                </div>
                <div className="row">
                  <span className="label">{c.scoredBy === "you" ? "scored by you" : "model's guess"}</span>
                  <span style={{ flex: 1 }} />
                  <button className="btn primary" onClick={() => void onPick(c.id)} disabled={busy}>
                    Pick this
                  </button>
                </div>
              </article>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}

function BriefView({ brief, saved, inProject, busy, onEdit, onSave, onNewProject, onStartStep }: { brief: Brief; saved: boolean; inProject: boolean; busy: boolean; onEdit: Props["onEdit"]; onSave: Props["onSave"]; onNewProject: Props["onNewProject"]; onStartStep?: Props["onStartStep"] }) {
  const steps = brief.firstSlice.steps;
  const minutes = steps.reduce((a, s) => a + s.minutes, 0);
  const next = steps.find((s) => !s.done);
  const setStep = (i: number, patch: Partial<SliceStep>) => onEdit({ firstSlice: { ...brief.firstSlice, steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) } });
  return (
    <div className="ship-grid">
      <div className="ship-col">
        <Section label="Brief">
          <Editable label="Title" value={brief.title} onSave={(v) => onEdit({ title: v })} big />
          <Editable label="For" value={brief.forWho} onSave={(v) => onEdit({ forWho: v })} />
          <Editable label="Problem" value={brief.problem} onSave={(v) => onEdit({ problem: v })} />
          <Editable label="First slice" value={brief.firstSlice.summary} onSave={(v) => onEdit({ firstSlice: { ...brief.firstSlice, summary: v } })} />
        </Section>
        <Section label="Out of scope" count={brief.outOfScope.length}>
          {brief.outOfScope.map((o) => (
            <div key={o} className="list-row">
              <span className="dim">–</span>
              <span className="grow">{o}</span>
            </div>
          ))}
        </Section>
        <Section label="Kill questions" note="answer these before you build much">
          {brief.killQuestions.map((q, i) => (
            <div key={q} className="list-row">
              <span className="mono dim">{i + 1}</span>
              <span className="grow">{q}</span>
            </div>
          ))}
        </Section>
      </div>
      <div className="ship-col">
        <Section label="First slice" note={`${steps.length} steps · ~${Math.round(minutes / 6) / 10}h`}>
          {steps.map((s, i) => (
            <div key={s.title} className={`slicestep${s.done ? " done" : ""}`}>
              <i aria-label={s.done ? "done" : "to do"}>{s.done ? "✓" : i + 1}</i>
              <div>
                <div className="title">{s.title}</div>
                <div className="evidence">{s.prompt}</div>
              </div>
              <span className="mono dim">{s.minutes}m</span>
              <button className={`tag${s.must ? " mine" : ""}`} onClick={() => setStep(i, { must: !s.must })} title="Must-haves stay when time runs short" disabled={saved}>
                {s.must ? "must" : "nice"}
              </button>
            </div>
          ))}
        </Section>
        <Section label="Stack">
          <div className="mono" style={{ fontSize: "var(--fs-s)" }}>
            {brief.stack.framework} · {brief.stack.data ?? "no database"} · {brief.stack.ai ?? "no AI"} · {brief.stack.host}
          </div>
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            The map gets {brief.map.pages.length + brief.map.api.length + brief.map.data.length + brief.map.ai.length} planned boxes, drawn dashed until the code exists.
          </div>
        </Section>
        <div className="row" style={{ marginTop: 16 }}>
          {!saved && inProject && (
            <button className="btn primary" onClick={() => void onSave()} disabled={busy}>
              Save BRIEF.md
            </button>
          )}
          {!saved && !inProject && (
            <button className="btn primary" onClick={() => void onNewProject()} disabled={busy}>
              Start the project
            </button>
          )}
          {saved && next && onStartStep && (
            <button className="btn primary" onClick={() => onStartStep(next)} disabled={busy}>
              Start: {next.title}
            </button>
          )}
          <span className="dim" style={{ fontSize: "var(--fs-s)" }}>
            {saved ? "Each step runs as a normal session, with cards you accept." : inProject ? "Written through a card; undo it like any step." : "Makes a new folder with BRIEF.md, NOTES.md and git, then opens it."}
          </span>
        </div>
      </div>
    </div>
  );
}

function Editable({ label, value, onSave, big }: { label: string; value: string; onSave: (v: string) => void; big?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <label className="formrow stack">
      <span className="label">{label}</span>
      <input className={`field${big ? " big" : ""}`} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== value && onSave(v.trim())} aria-label={label} />
    </label>
  );
}

export function Section({ label, count, note, children }: { label: string; count?: number; note?: string; children: React.ReactNode }) {
  return (
    <section className="cgroup">
      <div className="cgroup-head">
        <span className="label">{label}</span>
        {count !== undefined && <span className="label">{count}</span>}
        <span className="rule" />
        {note && <span className="label">{note}</span>}
      </div>
      <div className="section-body">{children}</div>
    </section>
  );
}
