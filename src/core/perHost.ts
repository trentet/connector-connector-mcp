// @reqs REQ-D024
/**
 * REQ-D024: one connector, a copy on each host it is installed on. A registry entry with a `perHost` block is a pattern, not a
 * connector: it is never registered itself. Each host label the host's hosts file lists for it gives one connector, built by putting
 * the label where the pattern says "{label}" (id, name, address, every secret reference). No host is named in src/ or in the
 * pattern: the install pipeline records a host after it installs the copy there (`cc hosts record`), and forgets it after it removes
 * the copy (`cc hosts forget`). The hosts file is data, outside the code, like the accounts file (REQ-D023).
 */
import fs from "node:fs";
import path from "node:path";
import type { ConnectorDef, Registry, Source } from "./types.js";
import { ccDataDir } from "./runLock.js";

export const LABEL = "{label}";
/** A host label: lower-case letters, digits and dashes (the form helm-host-kit uses for shell-<label>.trentt.me style names). */
export const LABEL_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface HostsFile { version: 1; hosts: Record<string, string[]>; source?: string }

/** REQ-D024: the host's own hosts file: CC_HOSTS_FILE, else hosts.json in cc's data folder (CC_DATA_DIR, else the HELM data root). */
export function hostsPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.CC_HOSTS_FILE || path.join(ccDataDir(env), "hosts.json");
}

export function validateHosts(h: unknown): string[] {
  const o = h as HostsFile;
  if (!o || typeof o !== "object" || o.version !== 1 || !o.hosts || typeof o.hosts !== "object" || Array.isArray(o.hosts)) return ["hosts file must be {version:1, hosts:{<pattern id>: [<host label>, ...]}}"];
  const errs: string[] = [];
  for (const [id, labels] of Object.entries(o.hosts)) {
    if (!Array.isArray(labels)) { errs.push(`hosts.${id}: must be a list of host labels`); continue; }
    const seen = new Set<string>();
    for (const l of labels) {
      if (typeof l !== "string" || !LABEL_RE.test(l)) errs.push(`hosts.${id}: "${String(l)}" is not a host label (lower-case letters, digits and dashes)`);
      else if (seen.has(l)) errs.push(`hosts.${id}: "${l}" is listed twice`);
      seen.add(String(l));
    }
  }
  return errs;
}

/** The hosts file (default: the host's own); a missing file means no host has a copy yet, so no per-host connector exists. */
export function loadHosts(f: string = hostsPath()): HostsFile {
  if (!fs.existsSync(f)) return { version: 1, hosts: {}, source: `none (no ${f})` };
  const h = JSON.parse(fs.readFileSync(f, "utf8")) as HostsFile;
  const errs = validateHosts(h);
  if (errs.length) throw new Error(`invalid hosts file ${f}:\n  ${errs.join("\n  ")}`);
  return { ...h, source: f };
}

/** Every string a source reads from: the template text, an envFile path or key, a file path, a vault label, an env name, a literal. */
function sourceTexts(s: Source | undefined): { secret: string[]; text: string[] } {
  const out = { secret: [] as string[], text: [] as string[] };
  if (!s) return out;
  switch (s.type) {
    case "literal": out.text.push(s.value); break;
    case "env": out.secret.push(s.name); break;
    case "envFile": out.secret.push(s.paths.join("|")); break;
    case "fileRegex": out.secret.push(s.path); break;
    case "vault": out.secret.push(s.label); break;
    case "template": {
      out.text.push(s.template);
      for (const v of Object.values(s.variables ?? {})) { const t = sourceTexts(v); out.secret.push(...t.secret); out.text.push(...t.text); }
      break;
    }
  }
  return out;
}

/** The host part of a URL text (templates included: "{{x}}" in the query does not matter). */
const hostOf = (u: string): string => (/^https?:\/\/([^/?#]+)/.exec(u)?.[1] ?? "");

/**
 * REQ-D024 checks on a pattern entry. Its id and name and the host of every address hold "{label}" (one copy per host, so no two hosts
 * share an address), and so does every secret reference (each host's copy has its own secrets, never another host's). A pattern carries
 * no googleOAuth or byAccount block (those name one machine or one account), and its own id never holds "{label}".
 */
export function perHostProblems(c: ConnectorDef, w: string): string[] {
  const p = c.perHost;
  if (p === undefined) return [];
  const errs: string[] = [];
  if (!p || typeof p !== "object") return [`${w}.perHost: must be {id, name}`];
  const extra = Object.keys(p).filter((k) => k !== "id" && k !== "name");
  if (extra.length) errs.push(`${w}.perHost: unknown field(s) ${extra.join(", ")}`);
  if (typeof p.id !== "string" || p.id.split(LABEL).length !== 2 || !/^[a-z0-9][a-z0-9-]*$/.test(p.id.replace(LABEL, "x"))) errs.push(`${w}.perHost.id: kebab-case with "${LABEL}" exactly once`);
  if (typeof p.name !== "string" || !p.name.includes(LABEL)) errs.push(`${w}.perHost.name: must hold "${LABEL}"`);
  if (c.id?.includes(LABEL)) errs.push(`${w}: the pattern's own id must not hold "${LABEL}" (perHost.id does)`);
  if (c.googleOAuth !== undefined) errs.push(`${w}: a perHost pattern cannot carry googleOAuth (it names one machine)`);
  if (c.byAccount !== undefined) errs.push(`${w}: a perHost pattern cannot carry byAccount`);
  const urls: [string, Source | undefined][] = [["url", c.url], ...Object.entries(c.urlByPlatform ?? {}).map(([k, v]) => [`urlByPlatform.${k}`, v] as [string, Source])];
  for (const [at, src] of urls) {
    if (!src) continue;
    const t = sourceTexts(src);
    if (!t.text.some((x) => hostOf(x).includes(LABEL))) errs.push(`${w}.${at}: the address's host must hold "${LABEL}" (each host's copy has its own address)`);
    for (const s of t.secret) if (!s.includes(LABEL)) errs.push(`${w}.${at}: secret reference "${s}" must hold "${LABEL}" (each host's copy has its own secrets)`);
  }
  if (c.auth?.headerValue) for (const s of sourceTexts(c.auth.headerValue).secret) if (!s.includes(LABEL)) errs.push(`${w}.auth.headerValue: secret reference "${s}" must hold "${LABEL}"`);
  return errs;
}

function fill<T>(v: T, label: string): T {
  if (typeof v === "string") return v.split(LABEL).join(label) as T;
  if (Array.isArray(v)) return v.map((x) => fill(x, label)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, label)])) as T;
  return v;
}

/** One host's connector from a pattern: "{label}" replaced everywhere, `perHost` dropped, `perHostOf` and `host` set. */
export function instanceOf(c: ConnectorDef, label: string): ConnectorDef {
  if (!c.perHost) throw new Error(`${c.id} is not a perHost pattern`);
  if (!LABEL_RE.test(label)) throw new Error(`"${label}" is not a host label (lower-case letters, digits and dashes)`);
  const { perHost, ...rest } = c;
  return { ...fill(rest, label), id: perHost.id.replace(LABEL, label), name: perHost.name.split(LABEL).join(label), perHostOf: c.id, host: label };
}

/**
 * REQ-D024: the registry as cc uses it. Every pattern is replaced by one connector per host the hosts file lists for it (none when it
 * lists none). A host listed for an id that is not a pattern, or a built id that is already taken, is an error: nothing is guessed.
 */
export function expandPerHost(reg: Registry, hosts: HostsFile): Registry {
  const patterns = new Map(reg.connectors.filter((c) => c.perHost).map((c) => [c.id, c]));
  const errs: string[] = [];
  for (const id of Object.keys(hosts.hosts)) if (!patterns.has(id)) errs.push(`hosts file${hosts.source ? ` ${hosts.source}` : ""} lists hosts for "${id}", which is not a perHost pattern in the registry`);
  const out: ConnectorDef[] = [];
  const ids = new Set(reg.connectors.filter((c) => !c.perHost).map((c) => c.id));
  for (const c of reg.connectors) {
    if (!c.perHost) { out.push(c); continue; }
    for (const label of hosts.hosts[c.id] ?? []) {
      const inst = instanceOf(c, label);
      if (ids.has(inst.id)) { errs.push(`${c.id} on host ${label} gives id "${inst.id}", which is already taken`); continue; }
      ids.add(inst.id);
      out.push(inst);
    }
  }
  if (errs.length) throw new Error(`per-host connectors:\n  ${errs.join("\n  ")}`);
  return { ...reg, connectors: out };
}

function writeHosts(next: HostsFile, file: string): void {
  const { source: _s, ...rest } = next;
  const errs = validateHosts(rest);
  if (errs.length) throw new Error(`the change would make ${file} invalid:\n  ${errs.join("\n  ")}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rest, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/**
 * REQ-D024: records that a pattern's copy is installed on a host (the pipeline calls it after the install), as one replace (temporary
 * file, then rename), then reads it back. The pattern must exist in the registry. Recording a host already listed writes nothing.
 */
export function recordHost(reg: Registry, patternId: string, label: string, file = hostsPath()): "written" | "already-listed" {
  const pat = reg.connectors.find((c) => c.id === patternId);
  if (!pat?.perHost) throw new Error(`"${patternId}" is not a perHost pattern in the registry; nothing was written`);
  if (!LABEL_RE.test(label)) throw new Error(`"${label}" is not a host label (lower-case letters, digits and dashes); nothing was written`);
  const base = fs.existsSync(file) ? loadHosts(file) : { version: 1 as const, hosts: {} };
  const list = base.hosts[patternId] ?? [];
  if (list.includes(label)) return "already-listed";
  expandPerHost(reg, { ...base, hosts: { ...base.hosts, [patternId]: [...list, label] } }); // refuses an id clash before anything is written
  writeHosts({ version: 1, hosts: { ...base.hosts, [patternId]: [...list, label] } }, file);
  if (!(loadHosts(file).hosts[patternId] ?? []).includes(label)) throw new Error(`host ${label} was written to ${file} but is not there on read-back (another writer changed the file at the same moment); run it again`);
  return "written";
}

/** REQ-D024: forgets a host for a pattern (the pipeline calls it after it removes the copy), then reads it back. Unlisted: writes nothing. */
export function forgetHost(patternId: string, label: string, file = hostsPath()): "written" | "not-listed" {
  if (!fs.existsSync(file)) return "not-listed";
  const base = loadHosts(file);
  const list = base.hosts[patternId] ?? [];
  if (!list.includes(label)) return "not-listed";
  const hosts = { ...base.hosts, [patternId]: list.filter((l) => l !== label) };
  if (!hosts[patternId].length) delete hosts[patternId];
  writeHosts({ version: 1, hosts }, file);
  if ((loadHosts(file).hosts[patternId] ?? []).includes(label)) throw new Error(`host ${label} is still in ${file} on read-back (another writer changed the file at the same moment); run it again`);
  return "written";
}
