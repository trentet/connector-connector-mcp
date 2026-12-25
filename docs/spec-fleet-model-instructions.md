# Fleet Model MCP Instructions (E34) — 2026-12-25

## Owner requirements (verbatim)

- **2026-12-25 09:01 AM CST (t256u):** "the fleet connector in of itself is specifically what tells you how many hosts exist and what connectors are on every single fucking host ... we have hubs and we have clients, which means that there's never under any circumstances ever a scenario in which there's only one host for one connector, except for scenarios where I myself with my own actual fucking quoted words have already predetermined that a specific fucking connector is only allowed on a specific fucking host"
- **2026-12-25 09:04 AM CST (t257u):** "You have to literally make it so it's fucking impossible for that to ever be forgotten by any AI ever... So how do we permanently make this so this is impossible for any AI model ever to ever make a reference to a connector or a host without validating these kinds of understandings"
- **2026-12-15 (HP-26):** "It is impossible to install a connector without making it both a hub and a client. The difference is a fucking switch."

## Requirement

- **FMI-01:** Every `McpServer` constructed by this repository passes `{ instructions: FLEET_MODEL_INSTRUCTIONS }` matching the canonical SHA-256 `486e0ac3642148e2c5258f183c6a2058464e56437758dff1bac8b27988adf57a` from `trentet/helm-host-kit` (`tools/lib/fleet-model-instructions.json`), so every MCP client (Grok, Claude, Cursor, etc.) receives the HELM fleet model on `initialize`.
