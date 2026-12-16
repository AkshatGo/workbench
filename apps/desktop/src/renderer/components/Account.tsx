import { useState } from "react";
import privacyText from "../../../../../docs/legal/privacy.md?raw";
import termsText from "../../../../../docs/legal/terms.md?raw";
import type { AccountStatus } from "../../shared/api.ts";
import { wb } from "../api.ts";

const plain = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Settings → Account. Optional: Workbench works fully without it, on your own key. */
export function AccountSection({ status, onStatus }: { status: AccountStatus | null; onStatus: (s: AccountStatus) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [legal, setLegal] = useState<"privacy" | "terms" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = async (f: () => Promise<AccountStatus | void>) => {
    setBusy(true);
    setErr(null);
    try {
      const s = await f();
      if (s) onStatus(s);
    } catch (e) {
      setErr(plain(e));
    } finally {
      setBusy(false);
    }
  };
  const pay = async (currency: "INR" | "USD") => {
    await wb.accountCheckout(currency);
    setNote("Finish paying in your browser. Pro turns on here within a minute.");
  };
  if (!status) return null;

  const legalLinks = (
    <span className="dim" style={{ fontSize: 12 }}>
      Read the{" "}
      <button className="linkish" aria-expanded={legal === "privacy"} onClick={() => setLegal(legal === "privacy" ? null : "privacy")}>
        privacy notice
      </button>{" "}
      and{" "}
      <button className="linkish" aria-expanded={legal === "terms"} onClick={() => setLegal(legal === "terms" ? null : "terms")}>
        terms
      </button>
      .
    </span>
  );

  return (
    <section aria-label="Account">
      <span className="label">Account</span>
      {status.state === "unavailable" && (
        <span className="dim" style={{ fontSize: 12 }}>
          {status.message}
        </span>
      )}

      {status.state === "signed-out" && (
        <>
          <span className="dim" style={{ fontSize: 12 }}>
            Optional. Sign in with GitHub to get Pro: model credits so you need no API key, and Recap progress on every computer. Your code never goes to Workbench's server.
          </span>
          {status.message && <div className="banner warn">{status.message}</div>}
          {legalLinks}
          <div className="list-row">
            <span className="grow dim" style={{ fontSize: 12 }}>
              Signing in means you accept both (version {status.consentVersion}).
            </span>
            <button className="btn primary" disabled={busy} onClick={() => void act(() => wb.accountSignIn())}>
              Sign in with GitHub
            </button>
          </div>
        </>
      )}

      {status.state === "signing-in" && (
        <>
          <span className="dim" style={{ fontSize: 12 }}>
            GitHub opened in your browser. Type this code there; Workbench signs you in as soon as you approve.
          </span>
          <div className="list-row">
            <span className="device-code mono" aria-label="Code to type on GitHub">
              {status.userCode}
            </span>
            <span className="grow dim mono" style={{ fontSize: 11 }}>
              {status.verificationUri}
            </span>
            <button className="btn ghost" onClick={() => void act(() => wb.accountCancelSignIn())}>
              Cancel
            </button>
          </div>
        </>
      )}

      {status.state === "signed-in" && (
        <>
          <div className="list-row">
            <span className={`tag${status.plan === "pro" ? " mine" : ""}`}>{status.plan}</span>
            <span className="grow mono">{status.login}</span>
            {status.offline && <span className="tag warn" title="Shown from the signed licence on this computer">offline</span>}
            <button className="btn ghost" disabled={busy} onClick={() => void act(() => wb.accountSignOut())}>
              Sign out
            </button>
          </div>
          {status.plan === "pro" ? (
            <div className="list-row">
              <span className="grow" role="status">
                {status.creditsUsd !== null && (
                  <>
                    <span className="mono">${status.creditsUsd.toFixed(2)}</span> of model credits left this month.{" "}
                  </>
                )}
                {status.periodEnd && (status.renews ? `Renews ${day(status.periodEnd)}.` : `Pro ends ${day(status.periodEnd)}; it will not renew.`)}
              </span>
              {status.renews && (
                <button className="btn" disabled={busy} onClick={() => void act(() => wb.accountCancelPro())}>
                  Cancel Pro
                </button>
              )}
            </div>
          ) : (
            <>
              <span className="dim" style={{ fontSize: 12 }}>
                Pro: model credits each month so the built-in agent, Idea Room and Recap need no API key of yours; Recap progress synced; priority support. You pay on Razorpay's or Stripe's own page; Workbench never sees your card or UPI details.
              </span>
              <div className="list-row">
                <span className="grow" />
                {status.payments.razorpay && (
                  <button className="btn primary" disabled={busy} onClick={() => void act(() => pay("INR"))}>
                    Get Pro · INR (UPI or card)
                  </button>
                )}
                {status.payments.stripe && (
                  <button className="btn" disabled={busy} onClick={() => void act(() => pay("USD"))}>
                    Get Pro · USD (card)
                  </button>
                )}
                {!status.payments.razorpay && !status.payments.stripe && <span className="dim" style={{ fontSize: 12 }}>Payments are not open yet.</span>}
              </div>
            </>
          )}
          {note && status.plan !== "pro" && <span className="dim" style={{ fontSize: 12 }}>{note}</span>}
          <div className="list-row">
            <span className="grow">{legalLinks}</span>
            <button
              className="btn ghost"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const r = await wb.accountExport();
                  setNote(r.saved ? "Saved your data." : null);
                })
              }
            >
              Download my data
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => setConfirmDelete(confirmDelete === null ? "" : null)}>
              Delete account
            </button>
          </div>
          {confirmDelete !== null && (
            <div className="delete-account">
              <span style={{ fontSize: 12 }}>
                This erases your account on Workbench's server{status.plan === "pro" ? " and cancels Pro now, with no further charge" : ""}. Your projects, keys and settings on this computer are not touched. Type <span className="mono">{status.login}</span> to confirm.
              </span>
              <div className="list-row">
                <input className="field mono" aria-label="Your GitHub login" value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} />
                <button className="btn danger" disabled={busy || confirmDelete !== status.login} onClick={() => void act(() => wb.accountDelete(confirmDelete))}>
                  Delete my account
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {legal && (
        <pre className="manual legal" aria-label={legal === "privacy" ? "Privacy notice" : "Terms"}>
          {legal === "privacy" ? privacyText : termsText}
        </pre>
      )}
      {err && <div className="banner fail">{err}</div>}
    </section>
  );
}
