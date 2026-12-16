import { useEffect, useRef, useState } from "react";
import type { BuildMap, FileView } from "../../shared/api.ts";
import { wb } from "../api.ts";
import { IconClose } from "./Icons.tsx";

interface Props {
  map: BuildMap;
  boxId: string;
  owners: string[];
  onOwners: (o: string[]) => void;
  onClose: () => void;
}

/** The code behind a map box, with who owns it and what connects to it. */
export function CodePeek({ map, boxId, owners, onOwners, onClose }: Props) {
  const box = map.boxes.find((b) => b.id === boxId);
  const [file, setFile] = useState<FileView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const focusRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    setFile(null);
    setErr(null);
    if (box?.file) wb.readFile(box.file).then(setFile, (e: Error) => setErr(e.message));
  }, [box?.file]);
  useEffect(() => focusRef.current?.scrollIntoView({ block: "center" }), [file]);

  if (!box) return null;
  const mine = !!box.file && owners.some((o) => (o.endsWith("/") ? box.file!.startsWith(o) : o === box.file));
  const ins = map.edges.filter((e) => e.to === box.id).map((e) => map.boxes.find((b) => b.id === e.from)?.label ?? e.from);
  const outs = map.edges.filter((e) => e.from === box.id).map((e) => map.boxes.find((b) => b.id === e.to)?.label ?? e.to);

  return (
    <aside className="peek" onClick={(e) => e.stopPropagation()} aria-label={`Code for ${box.label}`}>
      <header>
        <span className="path">{box.file ?? box.label}</span>
        {box.file && (
          <button className={`btn${mine ? "" : " ghost"}`} style={mine ? { color: "var(--mine)", borderColor: "var(--mine)" } : undefined} onClick={async () => onOwners(await wb.setOwner(box.file!, !mine))} title="The agent must ask before it touches code you own">
            {mine ? "Yours · unmark" : "Mark as mine"}
          </button>
        )}
        <button className="btn ghost" aria-label="Close" onClick={onClose}>
          <IconClose size={16} />
        </button>
      </header>
      <div className="about">
        <div>
          <b className="mono">{box.label}</b> <span className="dim">{box.detail}</span>
        </div>
        {ins.length > 0 && <div className="dim">Used by: {ins.join(", ")}</div>}
        {outs.length > 0 && <div className="dim">Uses: {outs.join(", ")}</div>}
      </div>
      {err && <div className="banner fail">{err}</div>}
      {box.file ? (
        <pre className="code">
          {(file?.text ?? "").split("\n").map((l, i) => (
            <span key={i} ref={i + 1 === box.line ? focusRef : undefined} className={`ln${i + 1 === box.line ? " focus" : ""}`}>
              {l || " "}
            </span>
          ))}
          {file?.truncated && <span className="ln dim">… file truncated</span>}
        </pre>
      ) : (
        <div className="about dim">This box comes from a dependency or config, not one file.</div>
      )}
    </aside>
  );
}
