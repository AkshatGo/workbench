import { useState } from "react";
import type { AccountStatus, Settings, UpdateStatus } from "../../shared/api.ts";
import { AccountSection } from "./Account.tsx";
import { wb } from "../api.ts";
import { IconClose } from "./Icons.tsx";
import { CrashSection, HelpSection, UpdatesSection } from "./Release.tsx";

interface Props {
  settings: Settings;
  keyInfo: { set: boolean; hint?: string; backend: string };
  onSettings: (s: Settings) => void;
  onKey: (k: { set: boolean; hint?: string; backend: string }) => void;
  onClose: () => void;
  update?: UpdateStatus | null;
  account?: AccountStatus | null;
  onAccount?: (s: AccountStatus) => void;
}

export function SettingsModal({ settings, keyInfo, onSettings, onKey, onClose, update = null, account = null, onAccount = () => {} }: Props) {
  const [key, setKey] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = async (p: Partial<Settings>) => onSettings(await wb.saveSettings(p));
  return (
    <div className="scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <header>
          <h2>Settings</h2>
          <button className="btn ghost" aria-label="Close" onClick={onClose}>
            <IconClose size={16} />
          </button>
        </header>
        <AccountSection status={account} onStatus={onAccount} />
        <section>
          <span className="label">Anthropic API key</span>
          <span className="dim" style={{ fontSize: 12 }}>
            Used only by the built-in agent, sent only to Anthropic, and stored encrypted by your OS keychain. Workbench never shows it to a model.
          </span>
          {keyInfo.set ? (
            <div className="list-row">
              <span className="tag mine">set</span>
              <span className="grow mono">sk-ant-{keyInfo.hint}</span>
              <button className="btn" onClick={async () => onKey(await wb.clearKey())}>
                Remove
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8 }}>
              <input className="field mono" type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Anthropic API key" />
              <button
                className="btn primary"
                disabled={!key}
                onClick={async () => {
                  try {
                    onKey(await wb.setKey(key));
                    setKey("");
                    setErr(null);
                  } catch (e) {
                    setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
                  }
                }}
              >
                Save
              </button>
            </div>
          )}
          {err && <div className="banner fail">{err}</div>}
        </section>
        <section>
          <span className="label">Theme</span>
          <div className="seg">
            {(["paper", "ink", "system"] as const).map((t) => (
              <button key={t} aria-pressed={settings.theme === t} onClick={() => save({ theme: t })}>
                {t === "paper" ? "Paper" : t === "ink" ? "Ink" : "Match system"}
              </button>
            ))}
          </div>
        </section>
        <section>
          <span className="label">Density</span>
          <div className="seg">
            {(["compact", "comfortable"] as const).map((d) => (
              <button key={d} aria-pressed={settings.density === d} onClick={() => save({ density: d })}>
                {d === "compact" ? "Compact" : "Comfortable"}
              </button>
            ))}
          </div>
        </section>
        <section>
          <span className="label">Questions</span>
          <span className="dim" style={{ fontSize: 12 }}>
            Quick checks on key steps in Pair mode, and a few questions in each Recap. A concept you get right twice is never asked again. A sprint can turn them off.
          </span>
          <div className="seg">
            {([true, false] as const).map((q) => (
              <button key={String(q)} aria-pressed={settings.questions === q} onClick={() => save({ questions: q })}>
                {q ? "Ask me" : "Off"}
              </button>
            ))}
          </div>
        </section>
        <section>
          <span className="label">Session budget</span>
          <span className="dim" style={{ fontSize: 12 }}>
            The built-in agent stops when its estimated spend for a session passes this.
          </span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span className="mono">$</span>
            <input
              className="field mono"
              style={{ width: 100 }}
              type="number"
              min={0.1}
              max={100}
              step={0.5}
              defaultValue={settings.budgetUsd}
              onBlur={(e) => {
                const v = Number(e.target.value);
                if (v > 0 && v <= 100) void save({ budgetUsd: v });
              }}
              aria-label="Budget in US dollars"
            />
          </div>
        </section>
        <UpdatesSection settings={settings} status={update} save={save} />
        <CrashSection settings={settings} save={save} />
        <HelpSection />
      </div>
    </div>
  );
}
