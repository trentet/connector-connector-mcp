// REQ-D038: a client install succeeds only when its own local listener is healthy.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { ENVS, PORTS } from "./env.mjs";

export async function verifyClient(env, deps = {}) {
  if (!ENVS.includes(env)) throw new Error("Usage: node scripts/verify-client.mjs <" + ENVS.join("|") + ">");
  const get = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const attempts = deps.attempts ?? 30;
  const delayMs = deps.delayMs ?? 1000;
  const url = "http://127.0.0.1:" + PORTS[env] + "/health";
  let last = "no attempt";
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await get(url, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const body = await r.json();
      if (body && body.status === "ok" && body.service === "connector-connector-mcp") return;
      throw new Error("unexpected health response");
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    if (i + 1 < attempts) await sleep(delayMs);
  }
  throw new Error("connector-connector-mcp did not become healthy at " + url + ": " + last);
}

export async function main(argv) {
  try {
    await verifyClient(argv[2]);
    console.log("connector-connector-mcp client is healthy on 127.0.0.1:" + PORTS[argv[2]]);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(resolve(process.argv[1]))).href === pathToFileURL(realpathSync(new URL(import.meta.url))).href) process.exitCode = await main(process.argv);
