# Deployment contract for connector-connector-mcp

## Source

Owner, 26 Dec 2026: add the missing helm-deploy.json for drive and connector-connector, spec-first, in their repos.
Owner fleet model t256u (25 Dec 2026): Fleet Connect is the source of truth for how many hosts exist and which connectors are on every host. Every connector is installed as a hub and a client across the hosts, except where the owner's own quoted words restrict it.
HP-26: "It is impossible to install a connector without making it both a hub and a client".

Without helm-deploy.json, the standard deployment pipeline (helm-host-kit docs/SPEC-deploy-pipeline.md) cannot deploy this repository.

## Requirements

- **DEP-01 (REQ-D036):** The repository root contains helm-deploy.json naming component connector-connector-mcp, kind helm-install, env production, and destinations {"from": "placement"}.
- **DEP-02 (REQ-D036):** The deployment contract contains no host list, address, port or secret. Destinations come only from inventory placement, and the existing FM-02 and HP-07 gates continue to decide whether a deployment is allowed. Existing role restrictions set by the owner's own words are preserved by that inventory.

## Test cases

- **TC-DEP-01:** helm-deploy.json exists and equals the contract in DEP-01. Fails when the file is missing or names another component, kind or environment.
- **TC-DEP-02:** helm-deploy.json has exactly the four declared fields and takes destinations only from placement. Fails when a fixed host or another field is added.
