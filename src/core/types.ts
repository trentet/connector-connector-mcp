export type Platform = "claude" | "chatgpt" | "grok";
export const PLATFORMS: Platform[] = ["claude", "chatgpt", "grok"];
/** Platforms whose add-connector UI has no custom-header field (verified by live probe 2026-10-01 for grok); auth must ride in the URL. */
export const HEADERLESS_PLATFORMS: Platform[] = ["chatgpt", "grok"];
export type Op = "add" | "remove" | "update" | "list" | "verify" | "probe";

/** A source describes HOW to obtain a string at run time. Values are never stored in the registry. */
export type Source =
  | { type: "literal"; value: string } // non-secret text only
  | { type: "env"; name: string }
  | { type: "envFile"; paths: string[]; key: string }
  | { type: "fileRegex"; path: string; pattern: string; group?: number }
  | { type: "vault"; label: string; field?: "username" | "password" }
  | { type: "template"; template: string; variables: Record<string, Source> };

/**
 * A connector whose server holds a Google OAuth grant (credentials.json + token.json) that Google expires after 7 days while the
 * OAuth app stays in Testing status. `cc reauth` renews it. Everything connector-specific lives here, in the registry, never in src/.
 */
export interface GoogleOAuthDef {
  /** Directory on the connector's own host holding credentials.json (read) and token.json (written). `%VAR%` is expanded on this machine. */
  secretsDir: string;
  /** The scopes the connector's server uses. The consent must request exactly these and Google must grant them all, or nothing is written. */
  scopes: string[];
  /** The Google account that owns the grant: its vault entry (username/password resolved inside the process, never returned or logged). */
  account: { vaultLabel: string; /** The vault entry also holds the account's authenticator (TOTP) secret: cc enters the current code when Google asks for 2-Step Verification. Absent = no code is ever entered. */ totp?: boolean };
  /**
   * Machine names (os.hostname(), or CC_HOST_NAME) allowed to renew this entry in a bulk run. When present and this machine is not listed, `cc reauth --all`
   * (and the MCP tool with "*") skips the entry with `skipped - not a renewer on <host>`; naming the entry explicitly still runs it. Case-insensitive. Absent = every machine.
   */
  renewers?: string[];
  /** The connector's server runs on another machine: files move with scp and commands with ssh. Absent = this machine. */
  host?: {
    ssh: string; keyFile: string; port?: number; os?: "windows" | "posix";
    /**
     * "ssh" (default): files move with scp, commands run over ssh. "gate": the login's forced command allows only `put <container> <file>`
     * (content on stdin) and `health <container>`, nothing else. Needs `credentialsFile`, no `restart`, and `secretsDir` ending in the container folder name.
     */
    transport?: "ssh" | "gate";
    /** gate only: where credentials.json lives on THIS machine (the gate offers no reads). `%VAR%` is expanded. A path, never the content. */
    credentialsFile?: string;
  };
  /** Run on the connector's host after the new token is in place (servers read token.json at start). */
  restart?: { command: string };
  /** Checked on the connector's host after the restart; if it fails, the previous token is restored. */
  /**
   * Checked on the connector's host after the new token is in place (and after the restart, when there is one); if it fails, the previous token is restored.
   * Without `restart` the server re-reads the file itself. A page that already says ok on the OLD token would then pass at once, so `expectRenewedAt`
   * makes cc write the renewal record first and require the health body to contain that record's `renewedAt`: proof the server loaded the NEW token.
   */
  /**
   * REQ-D015 `publicUrl`: the connector's public health address (for example its tunnel address). After the check on the host passes,
   * cc also fetches this address from the renewer machine itself and requires HTTP 200 and `contains`: a server that answers on 127.0.0.1
   * but refuses outside requests fails the renewal and the previous token is restored.
   */
  health?: { url: string; contains?: string; waitSeconds?: number; expectRenewedAt?: boolean; publicUrl?: string };
}

/** ACCT-C16: what one account may override for a connector. Secrets stay references (Source), never values. */
export interface AccountOverride {
  url?: Source;
  urlByPlatform?: Partial<Record<Platform, Source>>;
  /** Replaces auth.headerValue (header auth only). */
  headerValue?: Source;
}

export interface ConnectorDef {
  id: string;
  name: string;
  /** "test" connectors are on-demand only: `*` / --all skips them unless includeTest is set. Default "production". */
  tier?: "production" | "test";
  /** Display name differs on some platforms (verified: claude.ai calls the Drive connector by a shorter name). */
  nameByPlatform?: Partial<Record<Platform, string>>;
  description?: string;
  /** Default server URL. May be a template that embeds a secret (tokenized URL). */
  /** Required unless this is a Google-only entry (a `googleOAuth` block and `platforms: []`): then there is no MCP endpoint to register. */
  url?: Source;
  /** Per-platform URL override, e.g. ChatGPT cannot send headers so it needs a tokenized URL. */
  urlByPlatform?: Partial<Record<Platform, Source>>;
  /** header = custom request header (claude.ai); none = auth lives in the URL or the server is open; oauth = platform-driven. */
  auth: {
    mode: "header" | "none" | "oauth";
    headerName?: string;
    headerValue?: Source;
    /**
     * oauth only: the connector's OWN authorization page is a login form. Nobody is at the host, so cc signs in to it
     * with this vault credential (username/password resolved inside the process, never returned or logged). cc never
     * clicks an Approve/consent button on its own and never fills any other origin.
     */
    oauthLogin?: { vaultLabel: string };
  };
  platforms: Platform[];
  /**
   * ACCT-C16: per-account overrides, keyed by a registry/accounts.json id. Each Claude account can register the same
   * connector with its own credential, so the connector's server can tell which account is calling. A field given here
   * replaces the connector's own for that account only; anything not given falls back to the connector's own value.
   */
  byAccount?: Record<string, AccountOverride>;
  /** GitHub repo that holds this connector's code ("owner/name"). Lets `cc audit --google` match a repo to the entry that covers it. */
  repo?: string;
  /** Present when this connector's server holds a Google OAuth grant that `cc reauth` must keep alive. */
  googleOAuth?: GoogleOAuthDef;
  /**
   * REQ-D024: this entry is a pattern for a connector with one copy on each host it is installed on. It is never registered itself;
   * each host the hosts file lists for it gives one connector, with "{label}" replaced by the host label everywhere (src/core/perHost.ts).
   */
  perHost?: { id: string; name: string };
  /** REQ-D024: set on a connector built from a perHost pattern: the pattern's id and the host label. Never written in the registry. */
  perHostOf?: string;
  host?: string;
}

/** A repo the Google-coverage guard must not flag: it either legitimately has no connector grant to renew ("exempt") or is expected to get a googleOAuth block once it is deployed ("pending"). */
export interface GoogleOAuthExemption { repo: string; kind: "exempt" | "pending"; reason: string }

export interface Registry {
  version: 1;
  /** Repos with Google-OAuth-looking code that have no googleOAuth block, and why (see src/googleCoverage.ts). */
  googleOAuthExemptions?: GoogleOAuthExemption[];
  defaults?: { ifExisting?: "skip" | "update" | "fail" };
  connectors: ConnectorDef[];
}

export interface RunRequest {
  op: Op;
  connectors: string[]; // ids, or ["*"]
  platforms: Platform[];
  dryRun?: boolean;
  /** Also select tier "test" connectors when connectors includes "*". */
  includeTest?: boolean;
  ifExisting?: "skip" | "update" | "fail";
  /** registry/accounts.json id. Required (ACCT-001, ACCT-C05): run() refuses without it; CC_ACCOUNT and the file's default never choose one. Each account has its own signed-in browser profile. */
  account?: string;
}

export interface ItemResult {
  connector: string;
  platform: Platform;
  op: Op;
  status: "ok" | "skipped" | "dry-run" | "not-implemented" | "error";
  detail?: string;
  /** The account the item ran in, when it is not the default one. */
  account?: string;
}

export interface RunResult {
  ok: boolean;
  items: ItemResult[];
  /** Present when the work was started as a job (REQ-D003). */
  job_id?: string;
  jobStatus?: "running" | "ok" | "error";
  /** REQ-D008: work, cleanup, done or cleanup-timeout. */
  phase?: string;
  /** REQ-D009: the cc process running the job, and every process the job launched (PID, OS start time, port, profile, lane, end state). */
  serverPid?: number;
  processes?: import("./jobProcs.js").JobProcess[];
  detail?: string;
}
