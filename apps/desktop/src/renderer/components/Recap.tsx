import { useEffect, useState } from "react";
import type { AnswerResult, Recap as RecapData, RecapAnswer } from "../../shared/api.ts";
import { Section } from "./IdeaRoom.tsx";

interface Props {
  recap: RecapData | null;
  loading: boolean;
  onLoad: () => void;
  onAnswer: (answers: RecapAnswer[]) => Promise<AnswerResult[]>;
  onSave: () => Promise<void>;
}

const KIND = { added: "+", removed: "−", changed: "~" } as const;

/**
 * Close the loop after a session: what changed on the map, a few questions about
 * the code that just landed, then notes into NOTES.md. Number keys answer, S skips.
 */
export function Recap({ recap, loading, onLoad, onAnswer, onSave }: Props) {
  const [chosen, setChosen] = useState<Record<string, number | "skip">>({});
  const [results, setResults] = useState<AnswerResult[] | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setChosen({});
    setResults(null);
    setSaved(false);
  }, [recap]);
  const qs = recap?.questions ?? [];
  const current = qs.find((q) => chosen[q.id] === undefined);

  useEffect(() => {
    if (!current || results) return;
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const n = Number(e.key);
      if (n >= 1 && n <= current.choices.length) setChosen((c) => ({ ...c, [current.id]: n - 1 }));
      else if (e.key === "s" || e.key === "S") setChosen((c) => ({ ...c, [current.id]: "skip" }));
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [current, results]);

  const allAnswered = qs.length > 0 && qs.every((q) => chosen[q.id] !== undefined);
  useEffect(() => {
    if (!allAnswered || results) return;
    void onAnswer(qs.map((q) => ({ id: q.id, choice: chosen[q.id]! }))).then(setResults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allAnswered]);

  return (
    <div className="ship recap" aria-label="Recap">
      <header className="cleanup-head">
        <div>
          <h2>Recap</h2>
          <div className="dim" style={{ fontSize: "var(--fs-s)" }}>
            {recap ? recap.task : "Close the loop on your last session: what changed, and do you know why."}
          </div>
        </div>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onLoad} disabled={loading}>
          {loading ? "Reading the session…" : recap ? "Refresh" : "Recap last session"}
        </button>
        {recap && (
          <button
            className="btn primary"
            disabled={saved || (qs.length > 0 && !results)}
            title={qs.length > 0 && !results ? "Answer or skip the questions first" : "Append to NOTES.md"}
            onClick={async () => {
              await onSave();
              setSaved(true);
            }}
          >
            {saved ? "Saved to NOTES.md" : "Save to NOTES.md"}
          </button>
        )}
      </header>
      {!recap && !loading && <div className="cleanup-note dim">Nothing to recap yet. Run a session, then come back here.</div>}
      {recap && (
        <div className="ship-grid">
          <div className="ship-col">
            <Section label="On the map" count={recap.map.length}>
              {recap.map.length === 0 && <div className="dim">No boxes changed.</div>}
              {recap.map.map((m, i) => (
                <div key={i} className={`mapchange ${m.kind}`}>
                  <i aria-label={m.kind}>{KIND[m.kind]}</i>
                  <span className="label">{m.lane}</span>
                  <span className="grow">{m.label}</span>
                  {m.file && <span className="mono dim">{m.file}</span>}
                </div>
              ))}
            </Section>
            <Section label="Commits" count={recap.commits.length}>
              {recap.commits.map((c) => (
                <div key={c.sha} className="list-row">
                  <span className="mono dim">{c.sha.slice(0, 7)}</span>
                  <span className="grow">{c.title}</span>
                </div>
              ))}
            </Section>
            {recap.decisions.length > 0 && (
              <Section label="Your decisions">
                {recap.decisions.map((d, i) => (
                  <div key={i} className="decision">
                    <div className="evidence">{d.question}</div>
                    <div>{d.answer}</div>
                  </div>
                ))}
              </Section>
            )}
          </div>
          <div className="ship-col">
            <Section label="Check yourself" note={qs.length ? "1–3 answer · S skips" : undefined}>
              {qs.length === 0 && <div className="dim">{recap.quiet ?? "No questions this time."}</div>}
              {qs.map((q, qi) => {
                const pick = chosen[q.id];
                const r = results?.find((x) => x.id === q.id);
                return (
                  <div key={q.id} className={`rq${q === current ? " current" : ""}`}>
                    <div className="title">
                      <span className="mono dim">{qi + 1}.</span> {q.question}
                    </div>
                    {q.file && <div className="meta mono">{q.file}</div>}
                    <div className="choices">
                      {q.choices.map((c, i) => {
                        const right = r && r.correctChoice === c;
                        const wrong = r && pick === i && !right;
                        return (
                          <button key={i} className={`choice${pick === i ? " picked" : ""}${right ? " right" : ""}${wrong ? " wrong" : ""}`} disabled={pick !== undefined} onClick={() => setChosen((x) => ({ ...x, [q.id]: i }))}>
                            <span className="key">{i + 1}</span> {c}
                          </button>
                        );
                      })}
                      {pick === undefined && (
                        <button className="btn ghost" onClick={() => setChosen((x) => ({ ...x, [q.id]: "skip" }))}>
                          Skip <span className="key">S</span>
                        </button>
                      )}
                    </div>
                    {r && (
                      <div className={`verdict ${r.outcome}`}>
                        {r.outcome === "correct" ? "✓ Right." : r.outcome === "wrong" ? "✗ Not quite." : "Skipped."} {r.explain}
                        {r.mastered && <span className="tag mine" style={{ marginLeft: 6 }}>known: won't be asked again</span>}
                      </div>
                    )}
                  </div>
                );
              })}
              {recap.skippedKnown.length > 0 && <div className="dim" style={{ fontSize: "var(--fs-s)" }}>Not asked, you already know: {recap.skippedKnown.join(", ")}.</div>}
            </Section>
            <Section label="Files" count={recap.files.length}>
              {recap.files.map((f) => (
                <div key={f} className="mono" style={{ fontSize: "var(--fs-s)" }}>
                  {f}
                </div>
              ))}
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}
