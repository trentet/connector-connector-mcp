# HELM connector manual setup sheet

Canonical Google Doc: https://docs.google.com/document/d/1wK714vf66ZNa5Hj7T5YPaNo8dKP30-W6vQHpy3hE3VU/edit

Location: My Drive / HELM / HELM Connector Setup Cheat Sheet.

Generate from the current authorized Connector Connector registry checkout:

    node scripts/generate-manual-connector-sheet.mjs registry/connectors.json connector-sheet.txt
    node --test scripts/generate-manual-connector-sheet.test.mjs scripts/update-manual-connector-sheet.test.mjs

The content is deterministic for identical registry bytes and uses the actual platform and account override precedence. The document deliberately contains placeholders and source references, not live tokens, passwords or credential-bearing links. Do not share or commit resolved credentials. Resolve them locally from approved sources when manually adding a connector.

To refresh the same Google Doc, install the repository dependencies using the standard local workflow or point HELM_MCP_SDK_BASE at an existing authorized installation with the MCP SDK. Supply HELM_DRIVE_MCP_URL and, if required, HELM_DRIVE_MCP_API_KEY through approved local configuration/environment, never in command-line text or logs. Run:

    node scripts/update-manual-connector-sheet.mjs registry/connectors.json
    node scripts/update-manual-connector-sheet.mjs registry/connectors.json --apply

The first command checks for changes; the second updates the existing file if necessary, using HELM Drive, then reads it back. Do not edit the generated document concurrently: the connector currently does not expose Google Docs writeControl, so revision recheck narrows but does not eliminate the race before a write. The updater refuses wrong document identity, unexpected non-text structure, unresolved source shapes and missing generated markers. No write occurs when content matches. No cloud CI or release required.

The current registry includes an internal Google-only handoff record; this is not an installable MCP connector. Test entries are for on-demand testing only. Availability and platform account installation status are separate from the registration inventory.

The initial document was generated from registry commit a91dbcb and verified through the native HELM Drive connector.
