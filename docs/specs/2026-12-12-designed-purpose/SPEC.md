# Connector Connector's designed purpose

Source: Trent's message of 12 Dec 2026 20:20:10Z (2:20 PM CT), id cmsg_01XupCEpQPGJgc69otbHrLVLDvb1LVXv1KQEUx7WBBTtyE, in the thread "Remove blocking checks in HELM plugins that don't trace to your words". The whole message is kept byte for byte in `2026-12-12-trent-message.txt` beside this file (11725 bytes, sha256 `641b6232efa4bf904b969f989d9de75f56be0b1e2266e801f1f31e205d7cc34d`).

Status: **my understanding, for his accuracy review.** Nothing here is a requirement yet. His words (S50, S51): test cases come after he confirms this is accurate, and are written at the same time as the requirements, before any code. Every "Reading" line below is mine and needs his review; every quoted sentence is his, unchanged.

## D7. Connector Connector installs, removes and audits connectors, and nothing else

Owning repositories: connector-connector-mcp

His words:

- S38 (example and definition): "So that means that for example, a very very, very, very very common example where you fuck this up, is that we have our connector connector which has the ability to login to Claude and other major AI models and it has the ability to add in connectors to an account."
- S39 (example and definition): "Whole point of it is purely just to have it add connectors to the account."
- S40 (example and definition): "So what that means is is that the connector connector is specifically designed for installing and removing and auditing the list of connectors on a given account."
- S41 (complaint): "The problem that we have is that you have a strong history of repeatedly treating disconnector and my requirement that you’re only allowed to use the connectors for what they’re actually designed for, the problem is that you are interpreting that requirement in such a way where you’re claiming that oh the connector connector has functionality to log into Claude on assign in session and so therefore anything that we are doing that isn’t already in a pre-existing repository your code that would require us to log into Claude or to use Claude on and logged in session, would have to use the connector connector and it would have to be done in such a way where the actual code of that connector is actually being executed against instead of actually running the application and formally using the connector to actually initiate the calls."
- S42 (complaint): "Everything that I just expressed to you in the prior sentence is exactly the logic that you are using every single fucking time that I am asking you to log into Claude in a scenario where there’s some kind of need to log into an existing session, and that’s 100% wrong and it’s indirect violation of the entire fucking purpose of my original request."
- S43 (directive): "I’m not asking you here to solve individually just this one fucking example."
- S44 (directive): "I am still demanding that you solve for that, but this is the literal prime example of you repeatedly failing on this."

Reading (mine, for his review):

- Connector Connector's designed purpose is installing, removing and auditing the list of connectors on an account (S38 to S40).
- Its ability to sign in to Claude does not make it the tool for other work that needs a signed-in Claude session, and its code is never run directly to get that sign-in (S41, S42).
- Signing in to an existing Claude session for other work still has to be solved, as its own question with options (D3), and the rule fix must cover every connector, not only this one (S43, S44).

Exists today: Its README says the same purpose (add, remove, update, list, verify connectors). Its CLAUDE.md also carries two exceptions: cc browser signin (19 Oct) and cc settings apply, which writes claude.ai project instructions (your instruction of 3 Nov).

Open, for him to decide (asked one at a time after this review):

- cc settings apply goes beyond installing, removing and auditing connectors. Whether it stays is a question for you.
