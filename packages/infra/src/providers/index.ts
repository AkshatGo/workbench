import { auth } from "./auth.ts";
import { github } from "./github.ts";
import { neon } from "./neon.ts";
import type { Provider } from "./provider.ts";
import { render, renderHost } from "./render.ts";
import { vercel, vercelHost } from "./vercel.ts";
import type { Host } from "./host.ts";
import type { HostId } from "../types.ts";

/** In the order a project usually needs them: code home, data, sign-in, hosting. */
export const PROVIDERS: Provider[] = [github, neon, auth, vercel, render];
export const HOSTS: Record<HostId, Host> = { vercel: vercelHost, render: renderHost };
export const providerById = (id: string) => PROVIDERS.find((p) => p.info.id === id);
export type { Provider, RunContext } from "./provider.ts";
export type { DeployStatus, Host } from "./host.ts";
export { chooseHost } from "./host.ts";
