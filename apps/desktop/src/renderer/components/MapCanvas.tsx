import { useEffect, useMemo, useRef, useState } from "react";
import type { BuildMap } from "../../shared/api.ts";
import { BOX_H, BOX_W, fit, layoutMap } from "../layout.ts";

interface Props {
  map: BuildMap;
  /** Box ids the current step touches. */
  touched: Set<string>;
  owners: string[];
  selected: string | null;
  onSelect: (id: string | null) => void;
}

const isMine = (owners: string[], file?: string) => !!file && owners.some((o) => (o.endsWith("/") ? file.startsWith(o) : o === file));

export function MapCanvas({ map, touched, owners, selected, onSelect }: Props) {
  const layout = useMemo(() => layoutMap(map), [map]);
  const [zoom, setZoom] = useState(1);
  const wrap = useRef<HTMLDivElement>(null);
  const fitted = useRef<string | null>(null);
  // Fit the whole map in view the first time a project's map is shown; after that the zoom is yours.
  useEffect(() => {
    if (!wrap.current || fitted.current === map.root) return;
    fitted.current = map.root;
    const w = wrap.current.clientWidth - 20;
    setZoom(Math.max(0.8, Math.min(1, +(w / layout.width).toFixed(2))));
  }, [map.root, layout.width]);
  const hot = selected ?? [...touched][0] ?? null;

  return (
    <div className="mapwrap" ref={wrap} onClick={() => onSelect(null)}>
      <div className="maptools" onClick={(e) => e.stopPropagation()}>
        <span className="label">Build map</span>
        <span className="tag">{map.languages.map((l) => (l === "javascript" ? "JS" : "PY")).join(" + ") || "?"}</span>
        {map.frameworks.slice(0, 3).map((f) => (
          <span key={f} className="tag">
            {f}
          </span>
        ))}
        {map.coverage === "partial" && <span className="tag warn" title="Workbench could not map this project fully">partial</span>}
        <button className="btn ghost" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}>
          −
        </button>
        <span className="mono dim" style={{ fontSize: 11 }}>
          {Math.round(zoom * 100)}%
        </span>
        <button className="btn ghost" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}>
          +
        </button>
      </div>
      {map.notes.length > 0 && (
        <div className="notes" onClick={(e) => e.stopPropagation()}>
          {map.notes.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}
      {map.boxes.length === 0 ? (
        <div className="map-empty">
          <h2>Nothing to map yet</h2>
          <p className="dim">This project has no source files Workbench can read. Start with a task on the right, and the map fills in as you build.</p>
        </div>
      ) : (
        <div className="map" style={{ width: layout.width * zoom, height: layout.height * zoom }}>
          <svg width={layout.width * zoom} height={layout.height * zoom} viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label="Build map of the project">
            {layout.lanes.map((l) => (
              <g key={l.id}>
                <text className="lane-title" x={l.x} y={36}>
                  {l.title}
                </text>
                <line className="lane-rule" x1={l.x} x2={l.x + BOX_W} y1={44} y2={44} />
              </g>
            ))}
            {layout.edges.map((e) => {
              const isHot = hot !== null && (e.from === hot || e.to === hot);
              return (
                <g key={`${e.from}->${e.to}`}>
                  <path className={`edge${isHot ? " hot" : ""}`} d={e.d}>
                    <title>{e.via}</title>
                  </path>
                  <path className="arrow" d={`M${e.end.x},${e.end.y} l${-6 * e.end.dir},-3.5 v7 z`} style={isHot ? { fill: "var(--ink)" } : undefined} />
                </g>
              );
            })}
            {layout.boxes.map(({ box, x, y }) => {
              const mine = isMine(owners, box.file);
              const t = touched.has(box.id);
              const cls = `box${box.planned ? " planned" : ""}${t ? " touched" : ""}${selected === box.id ? " selected" : ""}`;
              return (
                <g
                  key={box.id}
                  className={cls}
                  transform={`translate(${x},${y})`}
                  tabIndex={0}
                  role="button"
                  aria-label={`${box.label}: ${box.detail}${box.planned ? ", planned, not built yet" : ""}${mine ? ", yours" : ""}${t ? ", touched by the current step" : ""}`}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelect(box.id);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      onSelect(box.id);
                    }
                  }}
                >
                  <rect className="frame" width={BOX_W} height={BOX_H} />
                  <text className="title" x={10} y={22}>
                    {fit(box.label, 24)}
                  </text>
                  <text className="sub" x={10} y={41}>
                    {fit(box.detail, 31)}
                  </text>
                  {mine && (
                    <g className="mine-tag" transform={`translate(${BOX_W - 38},-8)`}>
                      <rect width={34} height={14} />
                      <text x={6} y={10}>
                        MINE
                      </text>
                    </g>
                  )}
                  {box.planned && !t && (
                    <g className="plan-tag" transform={`translate(${BOX_W - 50},-8)`}>
                      <rect width={46} height={14} />
                      <text x={5} y={10}>
                        PLANNED
                      </text>
                    </g>
                  )}
                  {t && (
                    <g className="step-tag" transform={`translate(${mine ? BOX_W - 78 : BOX_W - 38},-8)`}>
                      <rect width={34} height={14} />
                      <text x={5} y={10}>
                        STEP
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
