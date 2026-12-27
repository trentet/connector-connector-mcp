# Changelog

## Unreleased

- **REQ-D038:** Remove the leftover client code that made scripts/install-tasks.ps1 invalid, and verify a client install through its local health endpoint instead of a command that exits 2.

- **REQ-D037:** A client install now runs an authenticated server on 127.0.0.1, using the existing bearer token from the vault. It still registers no tunnel. This revises REQ-D027, under which a client started no server.

- **REQ-D036:** Add helm-deploy.json so the standard deployment pipeline installs connector-connector-mcp in production on the hosts named by inventory placement.

- **REQ-D035 (helm-install.json):** Declare CC_CHROME_PROFILE in external_env so a standard reinstall preserves its existing value (SI-45). Add coverage tests and support CRLF script shebangs in the test runner.

## 0.2.23 — 2026-12-26

- **REQ-D034 (`src/threads.ts`):** A complete `cc threads` list read (`list.complete === "yes"` with no blocker) with 0 threads now succeeds (`ok: true`), while incomplete or blocked/page-drift reads stay `ok: false`.

