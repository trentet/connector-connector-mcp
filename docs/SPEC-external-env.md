# Preserve externally written environment keys (SI-45)

## Source

Owner, 25 Dec 2026 (t248u): all work must follow the owner's engineering standards.
Owner, 26 Dec 2026: "You are banned from ever temporarily implementing a fix that I give you a correction for. Has to be fucking programmatic and deterministic every fucking time".

On 25 Dec 2026 a standard reinstall rewrote a connector's environment file and removed keys written by outside setup scripts. The standard installer's SI-45 preserves existing keys declared in `external_env`; SI-27 still drops undeclared keys. A live audit on 25 Dec 2026 found the keys below in this component's existing environment files.

## Requirements

- **EXT-01:** Each install contract declares exactly the following existing externally written keys in `external_env`, so a standard reinstall preserves their existing values verbatim.

### `helm-install.json`

- `CC_CHROME_PROFILE`

`CC_CHROME_PROFILE` is an existing value written outside the installer. Preserving its stored value does not restore use of the old shared browser profile; the runtime continues to ignore that value. Keeping the stored value avoids silently deleting existing configuration during a reinstall.

- **EXT-02:** Every declared key is a valid, unique environment variable name and does not overlap `secrets`, `settings`, `host_settings`, or `roles.env_var`. The contract stores key names only. The installer does not create values for these keys or copy them to another host. Any other undeclared key continues to be dropped under SI-27. The same contract applies to every host.

## Test cases

- **TC-EXT-01:** Each contract's `external_env` equals the list in EXT-01. Breaks if a required key is removed or an unlisted key is added.
- **TC-EXT-02:** Every declared key matches `/^[A-Za-z_][A-Za-z0-9_]*$/`, appears once, and is absent from the installer's managed key lists. Breaks if a key is invalid, duplicated, contains a value, or overlaps a managed key.

- **REQ-D035:** The install contract and its tests above are traced to REQ-U031.
- **EXT-03:** Additional tests exercise the CLI, diagnostic probes, entry scripts, hidden-launch checks, adapters, vault client, profile leases, registry validation and account validation, with isolated fixtures. The probe tests build the current source themselves because the probes import dist/ (EXT-06). The full suite must meet the PR-11 coverage floors of 90% lines and 85.5% branches.

- **EXT-04:** The test runner loads repository scripts that begin with a shebang whether the checkout uses LF or Windows CRLF line endings. The production scripts and their shebangs remain unchanged. Breaks if a CRLF shebang prevents the start or deploy script from loading.
- **EXT-05:** Every new test removes its temporary folders with retries, so a folder that Windows briefly holds does not end the test run (PR-04). Breaks if a new test removes a folder recursively without retries.

- **EXT-06:** The diagnostic probe tests build the current source before running, so they pass in a fresh checkout where the pull request gate runs the test suite without a separate build. A failed build fails the probe tests.
- **TC-D035-01:** test/external-env-contract.test.ts checks that helm-install.json declares exactly CC_CHROME_PROFILE in external_env.
- **TC-D035-02:** test/external-env-contract.test.ts checks that every declared key is a valid, unique environment variable name and does not overlap installer-managed keys.
