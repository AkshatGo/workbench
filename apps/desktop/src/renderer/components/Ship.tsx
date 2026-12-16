import { useState } from "react";
import { THEMES, type DesignFinding, type InfraStatus, type Meter, type ProviderId, type ShipItem, type Theme } from "../../shared/api.ts";

export interface DeployState {
  state: string;
  url?: string;
  message?: string;
}

interface Props {
  status: InfraStatus | null;
  meters: Meter[];
  ship: ShipItem[];
  shipRunning: boolean;
  running: { name: string; command: string; ok?: boolean }[];
  deploy: DeployState | null;
  design: DesignFinding[];
  busy: boolean;
  onConnect: (id: ProviderId, token: string) => Promise<void>;
  onDisconnect: (id: ProviderId) => void;
  onProvision: () => void;
  onShip: () => void;
  onDeploy: () => void;
  onTheme: (id: string) => void;
  onHost: (host: "vercel" | "render") => void;
}

const MARK = { pass: "✓", warn: "!", fail: "✗", skip: "–" } as const;
const DEPLOY_STEPS = ["PUSHING", "QUEUED", "BUILDING", "READY"];

export function Ship(p: Props) {
  const fails = p.ship.filter((i) => i.status === "fail").length;
  const host = p.status?.host ?? "vercel";
  const hostName = host === "render" ? "Render" : "Vercel";
  const isLink = (r: { provider: string; kind: string }) => (r.provider === "vercel" && r.kind === "project") || (r.provider === "render" && r.kind === "service");
  const linked = p.status?.resources.find(isLink);
  const live = [...(p.status?.resources ?? [])].reverse().find((r) => r.kind === "deployment" || (r.provider === "render" && r.kind === "service" && r.url));
  const canDeploy = !!p.status?.resources.some((r) => r.provider === host && isLink(r)) && !!p.status?.providers.find((x) => x.info.id === host)?.connected;
  return (
    <div className="ship" aria-label="Ship">
      <header className="cleanup-head">
        <div>
          <h2>Ship</h2>
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            Your accounts, your data. Every cloud step is a card you accept first.
            {live?.url && (
              <>
                {" "}
                Live:{" "}
                <a className="mono" href={live.url} target="_blank" rel="noreferrer">
                  {live.url.replace(/^https:\/\//, "")}
                </a>
              </>
            )}
          </div>
        </div>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={p.onShip} disabled={p.busy}>
          {p.shipRunning ? "Checking…" : "Run Ship check"}
        </button>
        <button className="btn primary" onClick={p.onDeploy} disabled={p.busy || !canDeploy} title={canDeploy ? "Ship check, then a Deploy card" : `Connect ${hostName} and create the ${host === "render" ? "service" : "project"} first`}>
          Deploy
        </button>
      </header>

      <div className="ship-grid">
        <div className="ship-col">
          <Section label="Runs on" note={linked ? "linked" : p.status?.hostChosen ? "your choice" : "suggested for this stack"}>
            <div className="row">
              <div className="seg" role="radiogroup" aria-label="Host">
                {(["vercel", "render"] as const).map((h) => (
                  <button key={h} role="radio" aria-checked={host === h} aria-pressed={host === h} disabled={p.busy || (!!linked && linked.provider !== h)} onClick={() => host !== h && p.onHost(h)}>
                    {h === "vercel" ? "Vercel" : "Render"}
                  </button>
                ))}
              </div>
              <span className="dim" style={{ fontSize: "var(--fs-s)" }}>
                {linked ? `Deploys to ${hostName}. To move, delete the ${linked.provider === "render" ? "service" : "project"} there first.` : host === "render" ? "A long-running server: good for Express, Flask and FastAPI. Free services sleep after 15 minutes idle." : "Serverless: best for Next.js. Free Hobby plan is for non-commercial use."}
              </span>
            </div>
          </Section>

          <Section label="Accounts">
            {p.status?.providers.map((pr) => (
              <Account key={pr.info.id} pr={pr} busy={p.busy} onConnect={p.onConnect} onDisconnect={p.onDisconnect} />
            ))}
          </Section>

          <Section label="Next steps" count={p.status?.plans.length}>
            {p.status && p.status.plans.length === 0 && <div className="dim">Nothing to provision.</div>}
            {p.status?.plans.map((pl) => (
              <div key={pl.id} className="plan">
                <span className="agent-dot" aria-hidden="true" />
                <div>
                  <div className="title">{pl.title}</div>
                  <div className="evidence">{pl.what}</div>
                  {pl.env.length > 0 && <div className="meta mono">sets {pl.env.join(", ")}</div>}
                </div>
              </div>
            ))}
            {!!p.status?.plans.length && (
              <div className="row">
                <button className="btn" onClick={p.onProvision} disabled={p.busy}>
                  Review {p.status.plans.length} step{p.status.plans.length === 1 ? "" : "s"}
                </button>
                <span className="dim" style={{ fontSize: "var(--fs-s)" }}>
                  Each one appears as a card on the right. Nothing is created until you accept it.
                </span>
              </div>
            )}
          </Section>

          <Section label="Env" note={p.status ? `values in ${p.status.envFile}, never shown` : undefined}>
            {p.status && p.status.env.length === 0 && <div className="dim">The code reads no env vars.</div>}
            {!!p.status?.env.length && (
              <table className="envtable">
                <thead>
                  <tr>
                    <th className="label">Key</th>
                    <th className="label">Here</th>
                    <th className="label">Host</th>
                  </tr>
                </thead>
                <tbody>
                  {p.status.env.map((e) => (
                    <tr key={e.key}>
                      <td className="mono">{e.key}</td>
                      <td className={e.local ? "ok" : "warn"}>{e.local ? "set" : "missing"}</td>
                      <td className={e.host === null ? "dim" : e.host ? "ok" : "bad"}>{e.host === null ? "–" : e.host ? "set" : "missing"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          <Section label="Free tiers">
            {p.meters.length === 0 && <div className="dim">Connect a database or host to see usage.</div>}
            {p.meters.map((m) => {
              const pct = Math.min(1, m.used / m.limit);
              const tone = pct >= 1 ? "bad" : pct >= 0.8 ? "warn" : "ok";
              return (
                <div key={m.label} className="meter">
                  <span>{m.label}</span>
                  <span className="bar" role="meter" aria-valuenow={m.used} aria-valuemin={0} aria-valuemax={m.limit} aria-label={m.label}>
                    <i className={tone} style={{ width: `${Math.max(2, pct * 100)}%` }} />
                  </span>
                  <span className="mono dim">
                    {m.used} / {m.limit} {m.unit}
                    {m.period === "monthly" ? " /mo" : m.period === "daily" ? " /day" : ""}
                  </span>
                </div>
              );
            })}
          </Section>
        </div>

        <div className="ship-col">
          <Section label="Ship check" note={p.ship.length ? (fails ? `${fails} to fix` : "ready") : undefined}>
            {p.ship.length === 0 && !p.shipRunning && <div className="dim">Run it before real users see a version: secrets, env, install, tests, build, design and free tiers.</div>}
            {p.ship.map((i) => (
              <div key={i.id} className={`shipitem ${i.status}`}>
                <i aria-label={i.status}>{MARK[i.status]}</i>
                <div>
                  <div className="title">{i.title}</div>
                  <div className="evidence">{i.detail}</div>
                  {i.fix && i.status !== "pass" && <div className="fix">→ {i.fix}</div>}
                </div>
              </div>
            ))}
            {p.running.map((r) => (
              <div key={r.name} className={`shipitem ${r.ok === undefined ? "running" : r.ok ? "pass" : "fail"}`}>
                <i>{r.ok === undefined ? "…" : r.ok ? "✓" : "✗"}</i>
                <div className="mono">{r.command}</div>
              </div>
            ))}
          </Section>

          {p.deploy && (
            <Section label="Deploy">
              <div className="q-steps">
                {DEPLOY_STEPS.map((s) => {
                  const at = DEPLOY_STEPS.indexOf(p.deploy!.state);
                  const me = DEPLOY_STEPS.indexOf(s);
                  const cls = p.deploy!.state === "STOPPED" ? "" : me < at || p.deploy!.state === "READY" ? "passed" : me === at ? "running" : "";
                  return (
                    <span key={s} className={`q-step ${cls}`}>
                      <i>{cls === "passed" ? "✓" : cls === "running" ? "…" : "·"}</i> {s.toLowerCase()}
                    </span>
                  );
                })}
              </div>
              {p.deploy.state === "READY" && p.deploy.url && (
                <div className="banner ok" style={{ marginTop: 8 }}>
                  Live at{" "}
                  <a className="mono" href={p.deploy.url} target="_blank" rel="noreferrer">
                    {p.deploy.url}
                  </a>
                </div>
              )}
              {p.deploy.state === "STOPPED" && p.deploy.message && <div className="banner fail" style={{ marginTop: 8 }}>{p.deploy.message}</div>}
            </Section>
          )}

          <Section label="Design lint" count={p.design.length}>
            {p.design.length === 0 && <div className="dim">No design problems found.</div>}
            {p.design.map((d, i) => (
              <div key={i} className="shipitem design">
                <i className={d.severity === "error" ? "bad" : "warn"}>{d.severity === "error" ? "✗" : "!"}</i>
                <div>
                  <div className="title">{d.message}</div>
                  <div className="evidence">→ {d.fix}</div>
                  <div className="meta mono">
                    {d.file}:{d.line} · {d.rule}
                  </div>
                </div>
              </div>
            ))}
          </Section>

          <Section label="Starter themes">
            <div className="themes">
              {THEMES.map((t) => (
                <ThemeCard key={t.id} t={t} busy={p.busy} onApply={() => p.onTheme(t.id)} />
              ))}
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}

function Section({ label, count, note, children }: { label: string; count?: number; note?: string; children: React.ReactNode }) {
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

function Account({ pr, busy, onConnect, onDisconnect }: { pr: InfraStatus["providers"][number]; busy: boolean; onConnect: (id: ProviderId, token: string) => Promise<void>; onDisconnect: (id: ProviderId) => void }) {
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const needsToken = !!pr.info.token;
  return (
    <div className="account">
      <span className={`dot${pr.connected ? " on" : ""}`} aria-hidden="true" />
      <div className="who">
        <div className="title">
          {pr.info.name}
          {pr.account && <span className="mono dim"> · {pr.account}</span>}
        </div>
        <div className="evidence">{pr.info.freeTier}</div>
        {editing && (
          <form
            className="tokenform"
            onSubmit={async (e) => {
              e.preventDefault();
              setSaving(true);
              try {
                await onConnect(pr.info.id, token);
                setEditing(false);
              } finally {
                setSaving(false);
                setToken("");
              }
            }}
          >
            <input type="password" autoFocus aria-label={`${pr.info.name} token`} placeholder="Paste a token" value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="btn primary" disabled={!token.trim() || saving}>
              {saving ? "Checking…" : "Connect"}
            </button>
            {pr.info.token && (
              <a className="dim" href={pr.info.token.url} target="_blank" rel="noreferrer" style={{ fontSize: "var(--fs-s)" }}>
                Make a token
              </a>
            )}
          </form>
        )}
      </div>
      {needsToken &&
        !editing &&
        (pr.connected ? (
          <button className="btn ghost" onClick={() => onDisconnect(pr.info.id)} disabled={busy}>
            Disconnect
          </button>
        ) : (
          <button className="btn" onClick={() => setEditing(true)} disabled={busy}>
            Connect
          </button>
        ))}
      {!needsToken && <span className="label">no account needed</span>}
    </div>
  );
}

function ThemeCard({ t, busy, onApply }: { t: Theme; busy: boolean; onApply: () => void }) {
  const l = t.light;
  return (
    <div className="themecard">
      <div className="swatch" style={{ background: l.bg, color: l.text, borderColor: l.rule, fontFamily: `"${t.fonts.head}", var(--font-head)`, borderRadius: t.radius }}>
        <span style={{ fontWeight: 600 }}>{t.name}</span>
        <span style={{ display: "flex", gap: 4 }}>
          {[l.text, l.accent, t.dark.accent, t.dark.bg].map((c) => (
            <b key={c} style={{ background: c, borderColor: l.rule }} />
          ))}
        </span>
      </div>
      <div className="evidence">{t.idea}</div>
      <div className="meta mono">
        {t.fonts.head} / {t.fonts.body}
      </div>
      <button className="btn" onClick={onApply} disabled={busy}>
        Apply
      </button>
    </div>
  );
}
