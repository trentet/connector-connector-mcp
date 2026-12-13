# Operational recovery evidence - 12 December 2026

2026-12-12 evening CST: read-only live Google consent inspection reached accounts.google.com/signin/oauth/v3/warning. Existing signed-in identity reader returned zero identities. The expected address occurred only in a data-app-support-email attribute, which is not signed-in identity evidence. Do not weaken the account verification guard. The supported ChatGPT update operation returned not-implemented for Patchright; dry-run success is not evidence of an actual refresh.


## 2026-12-13 07:32–07:33 CST: Connector Connector production recovery

PR #130 merged to main caf7346767927c4ce410b5825680bde99af9b620 after the existing required cc/req-gate independently passed (566 passed, 0 failed, 17 skipped, 178/178 changed lines covered, 21 requirement test cases). The previous production revision d101b1c remained in place while the approval reader used its runtime. At 07:31 CST the reader and cloned CC browsers were absent; the existing repository deployment script was run with main and only the verified production server task/process tree was restarted. The deployment receipt records 2026-12-13T13:32:30.628Z. Origin 127.0.0.1:8810/health and public cc.trentt.me/health returned HTTP 200. Live production run run_3ca298b474cd6542 returned ok for both patchright-mcp and desktop-control on trenterrolthomas Claude; work-done ok=true at 13:33:02.321Z and browser exited at 13:33:02.716Z. Rollback task export, old deployment receipt and full gate report are in production/logs/incident-deploy-20261213-073216 on KNOTTYAI-PC.

The separate OAuth transport candidate 50a98eca2dbd52dce5ec76c3f7d7179d3c9661ed (PR #132) is not part of this production release. Its required remote gate is pending. The underlying Google identity and token recovery remain open. Claude registration readback is not evidence of successful invocation of the Desktop Control backend.

The temporary archive guard had expired; its identical existing 30-minute/five-hour schedule was reinstated, with rollback XML saved at C:\ProgramData\HELM\diagnostics\temp-archive-guard-before-morning-extension-20261213.xml. The immediate 07:31:49 CST run removed 130 stale plugin archives, 1,038,199,736 bytes; free space after deployment was 3,934,908,416 bytes. No scope expansion.


## 2026-12-13 07:36–07:37 CST: OAuth transport deployment

PR #132 merged to main 2569c8f3bcf6536c0595d53d8ea57faa18b13754 at 13:36:03Z after required cc/req-gate passed (569 tests, 22/22 changed lines, nine requirement cases). Existing production installer deployed main at 13:36:54.914Z during an idle window, preserving task export and previous receipt in production/logs/incident-deploy-20261213-073641. Local and public health returned HTTP 200 at 07:37:09 CST. Native cc_reauth dry_run for helm-audio-mcp and helm-vision-mcp returned ok=true and credentials readable on this machine. Real helm-vision-mcp renewal returned ACCOUNT_NOT_AUTHORIZED: the account signed in on Google could not be read; an unverified session is never used (observed before 07:37:37 CST; wrapper INVALID_ARGUMENT). No account check changed; no alternate route used to defeat refusal. Native Drive search independently passed. KPC replica remains unrecovered; Vision restoration not verified. Existing ChatGPT refresh PRs #85 and #89 have failed required gate statuses. No schema change deployed.
