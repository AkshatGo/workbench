import { useState } from "react";
import type { SprintStatus } from "../../shared/api.ts";

interface Props {
  sprint: SprintStatus;
  busy: boolean;
  onStart: (deadline: string, opts: { questions: boolean; keepWarm: boolean }) => Promise<void>;
  onUpdate: (patch: { questions?: boolean; keepWarm?: boolean }) => void;
  onStop: () => void;
  onCut: (titles: string[]) => void;
  onReadme: () => void;
  onClose: () => void;
}

/** In the top bar: the time left, amber in the last hour, red once it has passed. */
export function SprintPill({ sprint, onClick }: { sprint: SprintStatus; onClick: () => void }) {
  if (!sprint.settings) {
    return (
      <button className="btn ghost" onClick={onClick} title="Sprint mode: a deadline, a timer and a scope cutter">
        Sprint
      </button>
    );
  }
  const m = sprint.minutesLeft ?? 0;
  const tone = m < 0 ? "bad" : m < 60 ? "warn" : "";
  return (
    <button className={`pill ${tone}`} onClick={onClick} aria-label={`Sprint: ${sprint.timer}`}>
      <span className="label">sprint</span> {sprint.timer}
    </button>
  );
}

const inHours = (h: number) => {
  const d = new Date(Date.now() + h * 3600_000);
  d.setSeconds(0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function SprintPanel(p: Props) {
  const [deadline, setDeadline] = useState(() => inHours(24));
  const [questions, setQuestions] = useState(false);
  const [keepWarm, setKeepWarm] = useState(true);
  const s = p.sprint.settings;
  const cut = p.sprint.cut;
  return (
    <div className="popover" role="dialog" aria-label="Sprint mode">
      <header>
        <span className="label">Sprint mode</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost" onClick={p.onClose} aria-label="Close">
          ×
        </button>
      </header>
      {!s && (
        <form
          className="content"
          onSubmit={(e) => {
            e.preventDefault();
            void p.onStart(new Date(deadline).toISOString(), { questions, keepWarm });
          }}
        >
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            For a deadline: a timer, a scope cutter, questions off, and the live app kept awake for the demo.
          </div>
          <label className="formrow stack">
            <span className="label">Live by</span>
            <input className="field" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} aria-label="Deadline" />
          </label>
          <label className="check">
            <input type="checkbox" checked={questions} onChange={(e) => setQuestions(e.target.checked)} /> Keep Pair and Recap questions
          </label>
          <label className="check">
            <input type="checkbox" checked={keepWarm} onChange={(e) => setKeepWarm(e.target.checked)} /> Keep the live app warm (pings every 10 minutes until an hour after the deadline)
          </label>
          <button className="btn primary" disabled={p.busy || !deadline}>
            Start sprint
          </button>
        </form>
      )}
      {s && (
        <div className="content">
          <div className="sprint-timer">
            <span className={`big mono ${(p.sprint.minutesLeft ?? 0) < 0 ? "bad" : (p.sprint.minutesLeft ?? 0) < 60 ? "warn" : ""}`}>{p.sprint.timer}</span>
            <span className="dim mono" style={{ fontSize: "var(--fs-s)" }}>
              live by {new Date(s.deadline).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}
            </span>
          </div>
          {cut && (
            <div className={`banner ${cut.fits && !cut.drop.length ? "ok" : cut.fits ? "" : "fail"}`}>
              <div>{cut.message}</div>
              <div className="mono dim" style={{ fontSize: "var(--fs-xs)" }}>
                {cut.minutesNeeded} min of steps left · {Math.floor(cut.minutesLeft * 0.7)} min to build (30% kept for deploy and fixes)
              </div>
              {cut.drop.length > 0 && (
                <>
                  {cut.drop.map((d) => (
                    <div key={d.title} className="list-row">
                      <span className="dim">–</span>
                      <span className="grow">{d.title}</span>
                      <span className="mono dim">{d.minutes}m</span>
                    </div>
                  ))}
                  <button className="btn" onClick={() => p.onCut(cut.drop.map((d) => d.title))} disabled={p.busy}>
                    Move {cut.drop.length} to out of scope
                  </button>
                </>
              )}
            </div>
          )}
          {!cut && <div className="dim" style={{ fontSize: "var(--fs-s)" }}>No brief yet, so no scope to cut. The Idea Room makes one.</div>}
          <label className="check">
            <input type="checkbox" checked={s.questions} onChange={(e) => p.onUpdate({ questions: e.target.checked })} /> Pair and Recap questions
          </label>
          <label className="check">
            <input type="checkbox" checked={s.keepWarm} onChange={(e) => p.onUpdate({ keepWarm: e.target.checked })} /> Keep the live app warm
          </label>
          {s.keepWarm && (
            <div className="mono dim" style={{ fontSize: "var(--fs-xs)" }}>
              {p.sprint.warm ? `${p.sprint.warm.url.replace(/^https:\/\//, "")} · ${p.sprint.warm.last ? `${p.sprint.warm.last.ok ? "answered" : "failed"} ${new Date(p.sprint.warm.last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} in ${p.sprint.warm.last.ms}ms` : "first ping soon"}` : "Starts once the app is live."}
            </div>
          )}
          <div className="row">
            <button className="btn" onClick={p.onReadme} disabled={p.busy} title="README.md with the Build Map as the architecture diagram">
              Write README
            </button>
            <span style={{ flex: 1 }} />
            <button className="btn ghost" onClick={p.onStop} disabled={p.busy}>
              End sprint
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
