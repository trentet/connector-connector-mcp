# Revert of 4 Dec 2026: REQ-G004's numbers stop being stated as the owner's requirement

Audit row 499 of `audits/2026-12-04-made-up-requirements.md` (rules channel), verdict REVERT-PART.

## What the audit row says
REQ-G004 (the cc/req-gate poster never hangs) states exact numbers as a decided requirement: gh 60 s, git fetch
5 min, clone 10 min, other git 2 min, npm ci 15 min, npm install 5 min, change-gate 45 min, other 5 min, heartbeat
grace 60 s and 120 s, health grace 30 s, startup grace 120 s, watchdog slices of 30 s, restart after 10 s. Its text also
says "The 30-second slice is the regular automatic check-in the owner ordered for running work (REQ-U012)".

## His words behind it
REQ-U012 (15 Nov 2026, quoted in this ledger): running work must be checked on regularly and automatically without
human intervention, the root cause must be fixed, processes are identified by PID. That is the goal of REQ-G004 and it
stays. None of his words gives any of the numbers above, and none says 30 seconds.

## What goes away
1. The numbers in REQ-G004's text and in acceptance criteria AC1, AC3, AC4 and AC5, where they were stated as part of
   the decided requirement.
2. The sentence that attributes the 30-second slice to the owner's order (REQ-U012).

## What stays, and why
- The behaviour: every call the poster makes has a hard limit, the heartbeat, the hung verdict and the watchdog that
  restarts a hung poster by its PID. That is his REQ-U012 goal applied to the 2 Dec 2026 freeze (11.5 hours stuck).
- The same default values in the code (`LIMITS_MS`, `BEAT_GRACE_MS`, `IDLE_GRACE_MS` in scripts/status-poster.mjs,
  `WATCH_GRACE_MS`, `STARTUP_GRACE_MS` in scripts/poster-health.mjs, `$sliceSec` and the 10 s restart wait in
  scripts/run-req-gate-poster.ps1). A time limit cannot work without a value. Removing the values would give a call
  with no limit, which is the 2 Dec hang again; other values would be Claude's numbers too. REQ-G004 now names them
  as Claude's defaults, not the owner's words, that he may change.

## Consequence
No change in what runs: the poster, the health check and the watchdog behave exactly as before. Only the ledger's
claim changes. A full revert of REQ-G004 would bring back the hang of 2 Dec 2026: `gh` calls with no limit, and a
watchdog that only notices a poster that exits.

## Proof
`test/revert-made-up-g9.test.ts`.
