import { git } from "@workbench/core";
import { client } from "../http.ts";
import type { Provider } from "./provider.ts";
import type { ProvisionPlan } from "../types.ts";

const API = "https://api.github.com";

export const github: Provider = {
  info: {
    id: "github",
    name: "GitHub",
    kind: "repo",
    token: { url: "https://github.com/settings/personal-access-tokens/new", scopes: "fine-grained token: Administration (write) to create repositories, Contents (write) to push" },
    freeTier: "Unlimited private repositories.",
  },
  async verify(token, fetch) {
    const me = await client("github", API, token, fetch).get<{ login: string }>("/user");
    return { name: me.login };
  },
  plans(ctx) {
    if (ctx.github) return [];
    const plan: ProvisionPlan = {
      id: "github:create-repo",
      provider: "github",
      action: "create-repo",
      title: `Create private GitHub repo ${ctx.name}`,
      what: `Create a private repository named ${ctx.name} in your account, set it as origin, and push ${ctx.branch}.`,
      creates: [`github.com/<you>/${ctx.name} (private)`],
      env: [],
      envTargets: [],
      cost: "Free.",
      undo: "Workbench never deletes repositories. Delete it in the repo's Settings on GitHub if you change your mind.",
      input: { name: ctx.name, private: true, branch: ctx.branch },
    };
    return [plan];
  },
  async run(plan, rc) {
    const name = String(plan.input.name);
    const repo = await client("github", API, rc.token, rc.fetch).post<{ full_name: string; html_url: string; clone_url: string; id: number }>("/user/repos", { name, private: true, auto_init: false });
    await git(rc.ctx.root, ["remote", "add", "origin", repo.clone_url]);
    let pushed = "";
    try {
      await pushWithToken(rc.ctx.root, String(plan.input.branch), rc.token);
      pushed = ` and pushed ${plan.input.branch}`;
    } catch (e) {
      pushed = `. The push failed (${(e as Error).message.replaceAll(rc.token, "[token]")}); run \`git push -u origin ${plan.input.branch}\` yourself`;
    }
    const [owner = "", r = ""] = repo.full_name.split("/");
    rc.ctx.github = { owner, repo: r };
    return {
      plan,
      ok: true,
      summary: `Created ${repo.full_name}${pushed}.`,
      resources: [{ provider: "github", kind: "repo", id: String(repo.id), name: repo.full_name, url: repo.html_url }],
      env: {},
    };
  },
};

/**
 * Push with the token as an HTTP header passed through git's environment
 * config, so it never appears in argv, the remote URL or .git/config.
 */
export async function pushWithToken(root: string, branch: string, token: string): Promise<void> {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
  const { execFile } = await import("node:child_process");
  await new Promise<void>((resolve, reject) =>
    execFile("git", ["push", "-u", "origin", branch], { cwd: root, env, timeout: 120_000 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr).trim().split("\n").pop() || err.message)) : resolve())),
  );
}
