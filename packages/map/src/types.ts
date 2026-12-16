/** The Build Map: what a project is made of, and how the parts connect. */

export type Lane = "pages" | "api" | "data" | "ai" | "services" | "deploy" | "modules";

export const LANES: { id: Lane; title: string }[] = [
  { id: "pages", title: "Pages" },
  { id: "api", title: "API" },
  { id: "data", title: "Data" },
  { id: "ai", title: "AI" },
  { id: "services", title: "Services" },
  { id: "deploy", title: "Deploy" },
  { id: "modules", title: "Modules" },
];

export interface MapBox {
  id: string;
  lane: Lane;
  /** Short name, e.g. "POST /api/ask" or "users". */
  label: string;
  /** One line on what it is. */
  detail: string;
  /** Where it is defined, relative to the root. */
  file?: string;
  line?: number;
  /** In the brief but not in the code yet: drawn dashed. */
  planned?: boolean;
}

export interface MapEdge {
  from: string;
  to: string;
  /** Why they are connected, e.g. "imports db/schema.ts" or "fetch /api/ask". */
  via: string;
}

export type Framework = "nextjs" | "express" | "fastapi" | "flask" | "drizzle" | "sqlalchemy" | "prisma";

export interface BuildMap {
  root: string;
  languages: ("javascript" | "python")[];
  frameworks: Framework[];
  /** "full" when every framework found has a map parser; otherwise "partial". */
  coverage: "full" | "partial";
  /** Honest notes on what the map could not see. */
  notes: string[];
  boxes: MapBox[];
  edges: MapEdge[];
  stats: { files: number; parsed: number; ms: number };
}
