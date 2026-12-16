import { client } from "../http.ts";
import type { Provider } from "./provider.ts";

const API = "https://console.neon.tech/api/v2";
/** Free plan, per project (neon.com/docs/introduction/plans). */
export const NEON_FREE = { cuHours: 100, storageBytes: 1024 ** 3, egressBytes: 5 * 1024 ** 3 };
/** Nearest region to most of Workbench's first users (India); the card says so and it can be changed. */
export const NEON_DEFAULT_REGION = "aws-ap-southeast-1";

export const neon: Provider = {
  info: {
    id: "neon",
    name: "Neon Postgres",
    kind: "database",
    token: { url: "https://console.neon.tech/app/settings/api-keys", scopes: "personal API key" },
    freeTier: "Free plan: 100 CU-hours of compute and 1 GB storage per project each month, 5 GB egress.",
  },
  async verify(token, fetch) {
    const me = await client("neon", API, token, fetch).get<{ email?: string; name?: string; id: string }>("/users/me");
    return { name: me.email ?? me.name ?? me.id };
  },
  plans(ctx) {
    const needsDb = ctx.envRead.includes("DATABASE_URL") || ctx.data.length > 0;
    if (!needsDb || ctx.resources.some((r) => r.provider === "neon")) return [];
    const region = NEON_DEFAULT_REGION;
    return [
      {
        id: "neon:create-database",
        provider: "neon",
        action: "create-database",
        title: `Create a Neon Postgres database for ${ctx.name}`,
        what: `Create a Neon project "${ctx.name}" in ${region} (Singapore), and put its connection string in DATABASE_URL.`,
        creates: [`Neon project ${ctx.name} (${region}, Postgres 17)`],
        env: ["DATABASE_URL"],
        envTargets: ["local", "host"],
        cost: "Free plan. Workbench warns at 80% of the monthly compute and storage.",
        undo: "Delete the project in the Neon console; Neon keeps it recoverable for 7 days.",
        input: { name: ctx.name, region_id: region, pg_version: 17 },
      },
    ];
  },
  async run(plan, rc) {
    const r = await client("neon", API, rc.token, rc.fetch).post<{ project: { id: string; name: string; region_id: string }; connection_uris?: { connection_uri: string }[] }>("/projects", {
      project: { name: plan.input.name, region_id: plan.input.region_id, pg_version: plan.input.pg_version },
    });
    const uri = r.connection_uris?.[0]?.connection_uri;
    if (!uri) throw new Error("Neon made the project but returned no connection string. Copy it from the Neon console.");
    return {
      plan,
      ok: true,
      summary: `Created Neon project ${r.project.name} in ${r.project.region_id}; DATABASE_URL is set.`,
      resources: [{ provider: "neon", kind: "database", id: r.project.id, name: r.project.name, url: `https://console.neon.tech/app/projects/${r.project.id}` }],
      env: { DATABASE_URL: uri },
    };
  },
  async meter(rc) {
    const res = rc.ctx.resources.find((r) => r.provider === "neon");
    if (!res) return [];
    const { project } = await client("neon", API, rc.token, rc.fetch).get<{ project: { compute_time_seconds?: number; synthetic_storage_size?: number; data_transfer_bytes?: number } }>(`/projects/${encodeURIComponent(res.id)}`);
    return [
      { provider: "neon", label: "Neon compute", used: round((project.compute_time_seconds ?? 0) / 3600), limit: NEON_FREE.cuHours, unit: "CU-hours", period: "monthly" },
      { provider: "neon", label: "Neon storage", used: round((project.synthetic_storage_size ?? 0) / 1024 ** 2), limit: NEON_FREE.storageBytes / 1024 ** 2, unit: "MB", period: "never" },
      { provider: "neon", label: "Neon egress", used: round((project.data_transfer_bytes ?? 0) / 1024 ** 2), limit: NEON_FREE.egressBytes / 1024 ** 2, unit: "MB", period: "monthly" },
    ];
  },
};

const round = (n: number) => Math.round(n * 10) / 10;
