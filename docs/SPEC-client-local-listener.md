# Client role runs a local listener (REQ-D037)

## Source

Owner, 26 Dec 2026: verify each connector is listening via fleet_list_installed, and fix connector-connector on W540, which is installed but not listening.
HP-26 (15 Dec 2026): every connector is one installation holding hub and client; a switch sets the role.

## Requirement

- **REQ-D037:** A client install registers and starts the server task, which runs scripts/start.mjs bound to 127.0.0.1 and requires CC_MCP_BEARER_TOKEN. The client receives the existing CC_MCP_BEARER_TOKEN from the vault and generates no secret.
- The client remains a client (HELM_ROLE=client), including its read-only vault access (REQ-D033). It registers no tunnel, removes any existing tunnel task, and needs no cloudflared. The contract keeps serves: false so the host kit creates no tunnel or public health check for it.
- This revises REQ-D027 only in that a client now listens locally. REQ-D027's purpose is preserved: a client is not a public hub and does not become a second public endpoint.
- The hub install is unchanged.

## Test cases

- **TC-D037-01:** The client contract declares the existing bearer token, generates nothing, and starts the client task script.
- **TC-D037-02:** The client branch registers only the server task, removes the tunnel task, and verifies the local server.
