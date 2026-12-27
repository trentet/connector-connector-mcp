# Client install is valid and verifies its local listener (REQ-D038)

## Source

The deployment of REQ-D037 on 26 Dec 2026 rolled back on every host. On Windows, scripts/install-tasks.ps1 retained the old client loop and an unmatched closing brace, so PowerShell could not parse it. On DSM, the client started and listened, but the client verify command `node bin/cc.mjs --help` exited 2.

## Requirement

- **REQ-D038:** Every PowerShell script under scripts/ must parse without errors. The client install registers and starts only its local server task, and the hub registers its server and tunnel tasks. No client branch may return before registering the local server.
- A client install succeeds only when its own environment's loopback /health endpoint (production 8810, test 8811) answers HTTP 200 with status ok and service connector-connector-mcp. The check retries for a bounded time while the server starts, and fails otherwise. It reads no secret and opens no public endpoint.
- This preserves REQ-D027 and REQ-D037: the client stays local and registers no tunnel.

## Test cases

- **TC-D038-01:** PowerShell's own parser accepts every scripts/*.ps1 file, and the registration loop uses the role's task list with no early return.
- **TC-D038-02:** The client contract verifies with scripts/verify-client.mjs for the installed environment.
- **TC-D038-03:** The verification accepts only the expected healthy service, retries transient failures, and fails for an unhealthy, different, or absent service or an invalid environment.
