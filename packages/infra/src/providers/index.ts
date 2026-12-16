import { auth } from "./auth.ts";
import { github } from "./github.ts";
import { neon } from "./neon.ts";
import type { Provider } from "./provider.ts";
import { vercel } from "./vercel.ts";

/** In the order a project usually needs them: code home, data, sign-in, hosting. */
export const PROVIDERS: Provider[] = [github, neon, auth, vercel];
export const providerById = (id: string) => PROVIDERS.find((p) => p.info.id === id);
export type { Provider, RunContext } from "./provider.ts";
