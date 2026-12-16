import { useMemo, useState } from "react";
import { KIND_LABEL, type Finding, type ScanResult } from "../../shared/api.ts";
import type { CleanRun } from "../state.ts";

interface Props {
  scan: ScanResult | null;
  scanning: boolean;
  run: CleanRun;
  busy: boolean;
  onRescan: () => void;
  onApply: (ids: string[]) => void;
  onIgnore: (f: Finding) => void;
  onDone: () => void;
}

const FIX_LABEL = { "delete-file": "delete file", "remove-lines": "remove lines", unexport: "make private", "remove-dependency": "remove package" } as const;

/** Safe by default: high confidence, has a fix, and not in code the developer marked as theirs. */
export const defaultPick = (f: Finding) => !!f.fix && f.confidence === "high" && !f.owned;

export function Cleanup(p: Props) {
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const findings = p.scan?.findings ?? [];
  const chosen = picked ?? new Set(findings.filter(defaultPick).map((f) => f.id));
  const groups = useMemo(() => {
    const m = new Map<Finding["kind"], Finding[]>();
    for (const f of findings) m.set(f.kind, [...(m.get(f.kind) ?? []), f]);
    return [...m];
  }, [findings]);
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const live = [...chosen].filter((id) => findings.some((f) => f.id === id && f.fix));

  return (
    <div className="cleanup" aria-label="Cleanup">
      <header className="cleanup-head">
        <div>
          <h2>Cleanup</h2>
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            {p.scanning
              ? "Scanning for unused files, packages and code, AI leftovers, debug prints and stubs…"
              : p.scan
                ? `${p.scan.junkCount} to clean · ${findings.length} findings · ${(p.scan.ms / 1000).toFixed(1)} s`
                : ""}
          </div>
        </div>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={p.onRescan} disabled={p.scanning || p.busy}>
          Scan again
        </button>
      </header>
      <p className="cleanup-note">
        Nothing changes in your project until it is proven safe. Chosen fixes go on a separate branch, your tests and build run there, and only a green result is merged, as one step you can undo.
      </p>

      {p.scan?.skipped.map((s) => (
        <div key={s.tool} className="banner warn">
          <b className="mono">{s.tool}</b> did not run: {s.reason}
        </div>
      ))}

      <div className="cleanup-list">
        {p.scan && findings.length === 0 && <div className="banner ok">Nothing to clean. This project is tidy.</div>}
        {groups.map(([kind, list]) => (
          <section key={kind} className="cgroup">
            <div className="cgroup-head">
              <span className="label">{KIND_LABEL[kind]}</span>
              <span className="label">{list.length}</span>
              <span className="rule" />
            </div>
            {list.map((f) => (
              <FindingRow key={f.id} f={f} checked={chosen.has(f.id)} disabled={p.busy} onToggle={() => toggle(f.id)} onIgnore={() => p.onIgnore(f)} />
            ))}
          </section>
        ))}
      </div>

      <footer className="cleanup-bar">
        {p.run.running || p.run.result ? (
          <Quarantine run={p.run} onDone={p.onDone} />
        ) : (
          <>
            <span className="mono" style={{ fontSize: "var(--fs-s)" }}>
              {live.length} selected
            </span>
            <span style={{ flex: 1 }} />
            <button className="btn primary" disabled={live.length === 0 || p.busy} onClick={() => p.onApply(live)}>
              Clean {live.length} on a branch
            </button>
          </>
        )}
      </footer>
    </div>
  );
}

function FindingRow({ f, checked, disabled, onToggle, onIgnore }: { f: Finding; checked: boolean; disabled: boolean; onToggle: () => void; onIgnore: () => void }) {
  const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
  return (
    <div className={`finding${checked ? " on" : ""}`}>
      <input type="checkbox" aria-label={`Clean: ${f.title}`} checked={checked && !!f.fix} disabled={!f.fix || disabled} onChange={onToggle} />
      <div className="body">
        <div className="title">
          {f.title}
          {f.agentMade && <span className="tag agent">agent made</span>}
          {f.owned && <span className="tag mine">yours</span>}
        </div>
        <div className="evidence">{withCode(f.evidence)}</div>
        {f.caution && <div className="caution">{f.caution}</div>}
        <div className="meta mono">
          <span>{f.confidence} confidence</span>
          <span>{f.source}</span>
          {where && !f.title.includes(f.file!) && <span>{where}</span>}
          <span>{f.fix ? FIX_LABEL[f.fix.type] : "needs you"}</span>
        </div>
      </div>
      <button className="btn ghost" title="Not junk: do not raise this again" onClick={onIgnore} disabled={disabled}>
        Keep
      </button>
    </div>
  );
}

const MARK = { running: "…", passed: "✓", failed: "✗", "failed-before": "!" } as const;

function Quarantine({ run, onDone }: { run: CleanRun; onDone: () => void }) {
  const r = run.result;
  return (
    <div className="quarantine" role="status" aria-live="polite">
      <div className="q-steps">
        <span className={`q-step ${run.applied === null ? "running" : "passed"}`}>
          <i>{run.applied === null ? "…" : "✓"}</i> {run.applied === null ? "Applying fixes on a branch" : `${run.applied} fixes on a branch`}
        </span>
        {run.checks.map((c) => (
          <span key={c.name} className={`q-step ${c.state}`} title={c.state === "failed-before" ? "This was already failing before the cleanup, so it does not block the merge." : c.command}>
            <i>{MARK[c.state]}</i> <span className="mono">{c.command}</span>
            {c.ms !== undefined && <span className="dim mono"> {(c.ms / 1000).toFixed(1)}s</span>}
          </span>
        ))}
        {!r && run.applied !== null && run.checks.every((c) => c.state !== "running") && <span className="q-step running"><i>…</i> Checking</span>}
        {r && (
          <span className={`q-step ${r.status === "merged" ? "passed" : r.status === "failed" ? "failed" : ""}`}>
            <i>{r.status === "merged" ? "✓" : r.status === "failed" ? "✗" : "–"}</i> {r.status === "merged" ? "Merged" : r.status === "failed" ? "Not merged" : "Nothing to merge"}
          </span>
        )}
      </div>
      {r && (
        <div className="q-result">
          <span className={r.status === "merged" ? "mine" : r.status === "failed" ? "fail" : "dim"}>{r.message}</span>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onDone}>
            Done
          </button>
        </div>
      )}
      {r?.checks
        .filter((c) => !c.ok && !c.failedBefore)
        .map((c) => (
          <pre key={c.name} className="q-tail mono">
            {c.tail}
          </pre>
        ))}
    </div>
  );
}

/** Show `quoted code` in mono, everything else as prose. */
function withCode(text: string) {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i} className="mono">{part}</code> : part));
}
