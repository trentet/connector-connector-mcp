# Co-resident OAuth renewal repair

Observed during the December 12–13 incident: the production registry routes Audio and Vision to the KNOTTYAI-PC address over SSH even when Connector Connector is running on that same machine. The configured SSH key is absent there. The connector-owned OAuth configuration files are present locally. The prior dry-run misleadingly reported missing credentials.

The existing supported CLI was tested using a temporary, per-run registry with the remote transport removed only after checking the actual local address, account and file existence. Both Audio and Vision returned a successful dry-run result; the Windows Node process emitted a libuv shutdown assertion afterwards. A guarded real Vision renewal then reached Google and refused an unreadable signed-in identity. No consent, token exchange or credential change was reported.

This repair selects LocalTransport only for a verified literal local address, current OS account, matching OS, standard SSH endpoint and absolute local path. Gate connections, other users, remote addresses, custom SSH ports, ambiguous paths and DNS aliases stay on their configured transport. It does not change OAuth identity checks, scopes, token handling or health checks. No actual credential is used in the regression tests.

Run: node --experimental-transform-types --test test/transport-local-target.test.mjs

Live integration is outstanding: this is an isolated incident-branch change. Do not overwrite the concurrently modified production Connector Connector deployment. The account verification failure remains independent.
