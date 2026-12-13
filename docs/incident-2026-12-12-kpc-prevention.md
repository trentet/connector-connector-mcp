# KNOTTYAI-PC incident - 2026-12-12: prevention proposal

Status: PROPOSED; implementation and live regression tests are not yet complete. This is an incident-specific design proposal, not a change to an approved standard or a release authorization. Emergency changes are not permanent fixes. Keep source changes on reviewed branches and deploy through existing standard gates, from main only. No paid CI; use local/self-hosted checks.

## Renewal and client schema verification

**Observed evidence:** Registry API worked; OAuth dry run Drive fetch failed and Vision credentials path reported missing despite file metadata; Patchright runtime demanded session key but cached client schema rejected it. No end-to-end renewal success.

**Existing authority / integration:** Existing registry, cc_reauth and schema freshness workflows; standard SI/DP and E15.

## Proposed requirements and linked test cases

### KPC-CC-01

Requirement: Resolve host/credential references via approved provider, probe target and canonical path using same execution identity as renewal; distinguish dependency failure vs missing path; atomic renew with rollback.

Acceptance tests (proposed, not executed): TC-KPC-CC-01-A through scenario-specific cases: Vault unreachable, wrong host/user/path, zero-byte token, restart fails, successful renewal and fresh functional call.

Implementation trace: add code and actual test paths to the repository's existing traceability system when approved; gate rejects missing test or failing evidence.

### KPC-CC-02

Requirement: Compare live MCP tools/list schema digest against each registered platform/account's effective schema; require actual invocation of changed required parameters after refresh; never declare installed based on UI alone.

Acceptance tests (proposed, not executed): TC-KPC-CC-02-A through scenario-specific cases: Required session parameter added, stale cached schema, API rejects extra field, multiple accounts, successful refresh; per-account receipt without credential data.

Implementation trace: add code and actual test paths to the repository's existing traceability system when approved; gate rejects missing test or failing evidence.

## Completion gate

1. Review and reconcile this proposal with existing requirements; implement in source, not deployed copies.
2. Add unit/fault-injection and real-host/client integration tests tied to the IDs above; validate both directions of traceability and run through the existing self-hosted pipeline.
3. Prove deployment of the exact main commit on intended host/environment, functional dependency operation, rollback and fresh evidence. Record any intentionally disabled or unauthorized scope separately.
4. Close only after the runtime repair and permanent prevention pass independently. Do not mark these tests as passed from this document.

## Recovery evidence update

21:01 CST: after Vault recovery, helm-drive reauth dry-run passed its configured prerequisites; real renewal refused ACCOUNT_NOT_AUTHORIZED because Google signed-in account could not be read. Vision dry-run still reports remote credentials path not found. Do not bypass account verification or claim reauth completed.
