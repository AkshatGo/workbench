import { useState } from "react";
import type { DoctorItem, DoctorReport } from "../../shared/api.ts";

const MARK = { ok: "✓", warn: "!", fail: "✗", skip: "–" } as const;

/** One line over the map when this machine needs something before the first step. */
export function DoctorBanner({ report, onOpen }: { report: DoctorReport | null; onOpen: () => void }) {
  if (!report) return null;
  const fails = report.items.filter((i) => i.status === "fail").length;
  const warns = report.items.filter((i) => i.status === "warn").length;
  if (!fails && !warns) return null;
  const parts = [fails && `${fails} to fix`, warns && `${warns} to check`].filter(Boolean).join(", ");
  return (
    <button className={`doctor-banner ${fails ? "fail" : "warn"}`} onClick={onOpen}>
      <span className="label">toolchain</span>
      <span>{report.blocked ? "Workbench can't start a step on this machine yet" : fails ? "This project won't run here yet" : "Your setup works, with a few rough edges"}</span>
      <span className="mono">{parts}</span>
      <span className="go">Review →</span>
    </button>
  );
}

interface Props {
  report: DoctorReport | null;
  busy: boolean;
  onFix: (item: DoctorItem) => Promise<void>;
  onRecheck: () => void;
  onClose?: () => void;
  /** On Home: no project yet, so only the machine is checked. */
  compact?: boolean;
}

export function DoctorPanel({ report, busy, onFix, onRecheck, onClose, compact }: Props) {
  const [running, setRunning] = useState<string | null>(null);
  const items = report?.items ?? [];
  return (
    <section className={compact ? "panel doctor" : "doctor-sheet"} aria-label="Toolchain">
      <header>
        <span className="label">Toolchain</span>
        <span className="dim" style={{ fontSize: "var(--fs-s)", flex: 1 }}>
          {report ? `${items.filter((i) => i.status === "ok").length} of ${items.length} ready` : "Checking…"}
        </span>
        <button className="btn ghost" onClick={onRecheck} disabled={busy || !!running}>
          Check again
        </button>
        {onClose && (
          <button className="btn ghost" onClick={onClose} aria-label="Close toolchain">
            ×
          </button>
        )}
      </header>
      <div className="content">
        {!compact && <div className="dim" style={{ fontSize: "var(--fs-s)" }}>Each fix is a card on the right: you see the exact command before anything is installed.</div>}
        {items.map((i) => (
          <div key={i.id} className={`shipitem ${i.status}`}>
            <i aria-label={i.status}>{MARK[i.status]}</i>
            <div>
              <div className="title">{i.title}</div>
              <div className="evidence">{i.detail}</div>
              {i.status !== "ok" && i.fix?.kind === "manual" && (
                <pre className="manual mono">
                  {i.fix.text}
                  {i.fix.url && (
                    <>
                      {"\n"}
                      <a href={i.fix.url} target="_blank" rel="noreferrer">
                        {i.fix.url}
                      </a>
                    </>
                  )}
                </pre>
              )}
            </div>
            {i.status !== "ok" && i.fix?.kind === "command" && (
              <button
                className="btn"
                disabled={busy || !!running}
                title={i.fix.commands.map((c) => c.join(" ")).join(" && ")}
                onClick={async () => {
                  setRunning(i.id);
                  try {
                    await onFix(i);
                  } finally {
                    setRunning(null);
                  }
                }}
              >
                {running === i.id ? "Running…" : "Fix"}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
