# Claude Plugins UI migration (observed 2026-12-09)

Existing /customize/connectors/yours navigation redirected on a signed-in account to
/plugins/yours. The page showed Your plugins, All / Connectors / Skills,
Add, Active, and accessible View <name> / More actions for <name> buttons.
There were no tr elements even though Gmail and Google Calendar were visible.
The old adapter fails closed on 0 rows, so it never reaches its add step.

Observed successful custom header connector flow:
1. In the exact account-verified session, Your plugins > Add menu > Add custom connector.
2. Step 1 of 2, Server URL (type=url), Continue.
3. Step 2 of 2, Name (label Name), Sign-in method API key (detected),
   API key (password input labelled API key), Send as (combobox default
   Authorization: Bearer). Its options include x-api-key, api-key,
   x-api-token, x-auth-token, Authorization (no prefix), and Custom header.
   Use the exact registered header; never assume bearer. Fill secret via resolver, not logs.
4. Click Add. Do not treat submit, a job running, or an active card as proof of connection.
5. Fresh account-verified navigation to /plugins/yours, exact accessible
   View <name> button, detail Overview: Added and Connected,
   then Tools enumerates the discovered tools.

This is a verified manual readback, NOT a deployed adapter change. Support both
legacy table and the new card UI, with explicit identity, name and connection
readback; add regression tests for both. Keep selectors in data/selectors.
Do not infer empty list from zero tr rows. Verify exact state per connector,
including the explicit Connected detail state. Do not broaden the existing
credential/consent scope or report an unverified result as successful.