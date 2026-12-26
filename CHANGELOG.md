# Changelog

## 0.2.23 — 2026-12-26

- **REQ-D034 (`src/threads.ts`):** A complete `cc threads` list read (`list.complete === "yes"` with no blocker) with 0 threads now succeeds (`ok: true`), while incomplete or blocked/page-drift reads stay `ok: false`.

