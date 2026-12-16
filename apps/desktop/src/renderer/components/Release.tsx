import { useEffect, useState } from "react";
import type { CrashReport, Settings, UpdateStatus } from "../../shared/api.ts";
import { wb } from "../api.ts";

const plain = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function updateLine(s: UpdateStatus): string {
  switch (s.state) {
    case "idle":
      return "Not checked yet.";
    case "unavailable":
      return s.message;
    case "checking":
      return "Checking…";
    case "current":
      return `Up to date. Checked ${when(s.checkedAt)}.`;
    case "available":
      return `Version ${s.version ?? "?"} is available.`;
    case "downloading":
      return `Downloading ${s.version ?? "the update"}: ${s.percent}%`;
    case "ready":
      return `Version ${s.version ?? "?"} is downloaded. It installs when you restart.`;
    case "error":
      return s.message;
  }
}

/** Top bar: only shows up when there is something to do. */
export function UpdatePill({ status, onOpen }: { status: UpdateStatus | null; onOpen: () => void }) {
  if (!status || (status.state !== "available" && status.state !== "ready")) return null;
  return (
    <button className="pill update-pill" onClick={onOpen} title={updateLine(status)}>
      <span className="label">update</span>
      {status.state === "ready" ? `Restart for ${status.version ?? "the new version"}` : `${status.version ?? "New version"} available`}
    </button>
  );
}

export function UpdatesSection({ settings, status, save }: { settings: Settings; status: UpdateStatus | null; save: (p: Partial<Settings>) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void wb.appInfo().then((i) => setVersion(i.version));
  }, []);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(plain(e));
    } finally {
      setBusy(false);
    }
  };
  const s = status ?? { state: "idle" as const };
  return (
    <section aria-label="Updates">
      <span className="label">Updates{version ? ` · you have ${version}` : ""}</span>
      <span className="dim" style={{ fontSize: 12 }}>
        Ask: Workbench checks, and you choose when to download and restart. Automatic: it downloads in the background and installs when you quit. A running step is never interrupted.
      </span>
      <div className="seg">
        {(["ask", "auto", "off"] as const).map((u) => (
          <button key={u} aria-pressed={settings.updates === u} onClick={() => void save({ updates: u })}>
            {u === "ask" ? "Ask me" : u === "auto" ? "Automatic" : "Off"}
          </button>
        ))}
      </div>
      <div className={`list-row update-row ${s.state}`}>
        <span className="grow" role="status">
          {updateLine(s)}
        </span>
        {s.state === "downloading" && <progress max={100} value={s.percent} aria-label="Download progress" />}
        {(s.state === "current" || s.state === "idle" || s.state === "error") && (
          <button className="btn" disabled={busy} onClick={() => void act(() => wb.updateCheck())}>
            Check now
          </button>
        )}
        {s.state === "available" && (
          <button className="btn primary" disabled={busy} onClick={() => void act(() => wb.updateDownload())}>
            Download
          </button>
        )}
        {s.state === "ready" && (
          <button className="btn primary" disabled={busy} onClick={() => void act(() => wb.updateInstall())}>
            Restart and install
          </button>
        )}
      </div>
      {s.state === "available" && s.notes && <pre className="manual">{s.notes}</pre>}
      {err && <div className="banner fail">{err}</div>}
    </section>
  );
}

export function CrashSection({ settings, save }: { settings: Settings; save: (p: Partial<Settings>) => Promise<void> }) {
  const [reports, setReports] = useState<CrashReport[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [server, setServer] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    void wb.crashList().then(setReports);
    void wb.appInfo().then((i) => setServer(i.crashServer));
  }, []);
  const unsent = reports.filter((r) => !r.sent).length;
  return (
    <section aria-label="Crash reports">
      <span className="label">Crash reports</span>
      <span className="dim" style={{ fontSize: 12 }}>
        When Workbench crashes it saves a short report on this computer. It holds the error and where it happened; secrets, your name, file paths and URLs are removed first. Turn this on to send them so crashes get fixed; you can read each one below, exactly as it would be sent.
      </span>
      <div className="seg">
        {([false, true] as const).map((c) => (
          <button key={String(c)} aria-pressed={settings.crashReports === c} onClick={() => void save({ crashReports: c })}>
            {c ? "Send reports" : "Keep them here"}
          </button>
        ))}
      </div>
      {!server && <span className="dim mono" style={{ fontSize: 11 }}>This build has no crash server, so reports stay on this computer either way.</span>}
      {reports.length === 0 ? (
        <span className="dim" style={{ fontSize: 12 }}>
          No crashes saved.
        </span>
      ) : (
        <div className="crash-list">
          {reports.map((r) => (
            <div key={r.id} className="crash">
              <div className="list-row">
                <span className={`tag${r.sent ? " mine" : ""}`}>{r.sent ? "sent" : "saved"}</span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {r.where}
                </span>
                <span className="grow dim mono" style={{ fontSize: 11 }}>
                  {when(r.at)}
                </span>
                <button className="btn ghost" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                  {open === r.id ? "Hide" : "Read"}
                </button>
                <button className="btn ghost" onClick={async () => setReports(await wb.crashRemove(r.id))}>
                  Delete
                </button>
              </div>
              <div className="mono crash-msg" title={r.message}>
                {r.message}
              </div>
              {open === r.id && <pre className="manual crash-json">{JSON.stringify(r, null, 2)}</pre>}
            </div>
          ))}
          <div className="list-row">
            <span className="grow" />
            {settings.crashReports && unsent > 0 && server && (
              <button
                className="btn"
                onClick={async () => {
                  const r = await wb.crashSend();
                  setNote(r.reason ?? `Sent ${r.sent}.`);
                  setReports(await wb.crashList());
                }}
              >
                Send {unsent} now
              </button>
            )}
            <button className="btn ghost" onClick={async () => setReports(await wb.crashClear())}>
              Delete all
            </button>
          </div>
        </div>
      )}
      {note && <span className="dim" style={{ fontSize: 12 }}>{note}</span>}
    </section>
  );
}

/** Uncaught renderer errors go to the main process, which scrubs and saves them. */
export function catchRendererErrors(): () => void {
  const onError = (e: ErrorEvent) => void wb.reportError(String(e.message ?? e.error), (e.error as Error | undefined)?.stack).catch(() => {});
  const onRejection = (e: PromiseRejectionEvent) => {
    const r = e.reason as Error | undefined;
    void wb.reportError(String(r?.message ?? r), r?.stack).catch(() => {});
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/** Settings → Help: where to report a problem, and what to paste into it. */
export function HelpSection() {
  const [diag, setDiag] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <section aria-label="Help">
      <span className="label">Help</span>
      <span className="dim" style={{ fontSize: 12 }}>
        Something wrong or confusing? Report it with the diagnostics below: version, system, toolchain and agent status. No paths, names, code or keys.
      </span>
      <div className="list-row">
        <span className="grow" />
        <button
          className="btn ghost"
          onClick={async () => {
            const d = await wb.diagnostics();
            setDiag(d);
            try {
              await navigator.clipboard.writeText(d);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          Copy diagnostics
        </button>
        <button className="btn" onClick={() => void wb.openSupport()}>
          Report a problem
        </button>
      </div>
      {diag && (
        <>
          {copied && <span className="dim" style={{ fontSize: 12 }}>Copied. Paste it into your report.</span>}
          <pre className="manual" aria-label="Diagnostics">
            {diag}
          </pre>
        </>
      )}
    </section>
  );
}
