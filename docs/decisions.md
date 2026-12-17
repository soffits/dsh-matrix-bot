# Decisions

## Building blocks

- Own plugin. The DSH Matrix plugins on npm don't fit: `dsh-matrix-agent` has no end-to-end encryption, and `@xmanrui/dsh-im` uses the deprecated libolm with no cross-signing, key backup or Spaces. OpenClaw's `@openclaw/matrix` (MIT) was read for its practice: it runs matrix-js-sdk with the WASM crypto and keeps the crypto store alive across restarts by snapshotting a fake IndexedDB to disk, which takes a lot of its code.
- Client: `@vector-im/matrix-bot-sdk` (Element's maintained fork of matrix-bot-sdk, MIT) with `@matrix-org/matrix-sdk-crypto-nodejs` (Apache-2.0, the Rust crypto with a SQLite store on disk). It is made for bots, keeps its crypto state in plain files that survive restarts, and already has cross-signing setup, secret storage and key backup. matrix-js-sdk would need the IndexedDB snapshot layer above and keeps a full client model in memory. Both packages are pinned to exact versions.
- The crypto package fetches its native library in a postinstall script, so a profile that installs with pnpm must approve that package's build script (`pnpm approve-builds`). README says so.
- Node 24 or newer: the Element fork and the crypto package both require it.
- `markdown-it` (MIT) turns answers into the HTML subset Matrix clients render; raw HTML in an answer is escaped, not passed on.
- The final answer and `[SILENT]`, models, voice and the sender tagger come from `@soffits/dsh-plugin-sdk/channel`, shared with soffits/dsh-telegram-bot so the chat bridges behave alike and a fix lands once; session handling, steering and recording sends were adapted from the Telegram bot. The sender is recorded on each prompt as `source.principal` (kind `matrix-user`, the room in `chat`), and the send time and reply as `source.envelope`; the bot adds no text or notice, and dsh-message-context renders it for the model, the same for every channel.

## Login and encryption

- Password login through `/_matrix/client/v3/login`: Matrix Authentication Service answers it through its compatibility layer, and a bot cannot do the browser OAuth flow. The homeserver must be HTTPS unless `allowInsecureHttp` is set for a local test server. The password is read from `passwordFile` only to log in; the access token and device id are kept in `session.json` (0600). The login follows no redirect, which would carry the password to wherever it points.
- `$DSH_HOME/matrix`, `account`, state and media directories are kept at 0700; secrets and state are written with random temporary names and exclusive create.
- The stored login is matched to the account as configured, not as the server spells the user id: a mismatch (a localpart, other letter case) made a new device at every start, and Synapse allows an account only a few logins in a row.
- An access token that stops working (`M_UNKNOWN_TOKEN`) means a new login with the same device id, so the crypto store stays valid; if the server hands out another device id, the SDK opens a crypto store of its own for that device and a new device is set up.
- On the first start the bot creates its cross-signing keys (MSC3967 lets the first upload go without interactive auth, which MAS servers can't do for bots), secret storage with a new recovery key, and a server-side key backup whose key is kept in secret storage. The recovery key is written once to `recoveryKeyFile` (0600) and never logged or sent. A file there that does not open the account's secret storage (another account's key, say) is never overwritten: setup stops and says so. One that does open it, left by a setup that stopped halfway, is used.
- On a new device of an account that already has cross-signing, the bot reads the recovery key from `recoveryKeyFile`, imports the cross-signing keys from secret storage, signs its device and turns on the backup. Without the key it runs unverified and says so in its status; it never resets the account's cross-signing by itself.
- Rooms the bot creates are encrypted from their first event. Whether a room is encrypted is read before every media upload, so enabling encryption later also covers files.
- A device that verifies itself with the recovery key imports the cross-signing keys through the crypto machine directly, not the SDK's helper: that helper keeps a native device object alive, and one alive at exit makes the crypto library abort the process.
- Stopping lets no further sync batch be processed (the SDK's own stop would still process the request in flight) and saves no sync token for an unprocessed one. The crypto store is closed only when no call into it runs: every call to the crypto machine is counted, and new ones fail once the stop began. Closing it under a running call corrupted memory and crashed the process in CI; leaving it open is no way out either, as the library aborted the process when a store was dropped outside its runtime, which is where the garbage collector would drop it. A new connection to the same account directory waits for that stop, process-wide, since a reloaded plugin connects while the old instance is still stopping and both would use one store. An open store is also closed on process exit, since the native library aborts when it is dropped outside its runtime.

## Spaces and rooms (power levels)

- The person is made admin with a power levels update right after the bot creates a room, not in `power_level_content_override`: room version 12 refuses creators in the power levels, and in older versions overriding `users` would drop the bot's own level.

## Spaces and rooms

- Each allowed person gets their own private Space, never a shared one (like each person's own Telegram chat). The bot makes it when the person first invites it to a room or a direct chat, invites them and gives them power level 100. A Space the person made and invited the bot to is adopted instead, when the person made or administers it and the bot may add rooms to it; otherwise the bot says which power level it needs or leaves a Space the inviter does not administer.
- A Space has a lobby room (the bot's display name), which is also a session; `help` is pinned there.
- A room inside a person's Space is one of that person's sessions: only that person's messages count there, others are ignored. A room the person creates in their Space is joined when it appears as a child (`m.space.child`) from that person, or when they invite the bot; `new` makes one from any client. A Space already belonging to one person is never adopted for another.
- One person's room claims and Space adoptions run one at a time: an invite and the message already waiting in that room both claim it, and side by side they made two Spaces.
- Any other room an allowed person invites the bot to (a direct chat or not) becomes that person's room and is added to their Space.
- One room is one session; the room → session map lives in `state.json`. Sessions and workspaces remember the room owner that first used them; `!sessions` never lists or binds another person's session or workspace.
- A session that belongs to one person (it was shown in their room) sends and lists only that person's rooms; sessions no room ever showed (Web, jobs, subagents) belong to the host and reach every room. `from` is given by the caller, so this keeps agents in their lane; it is no boundary against code running as the DSH user.

## Messages

- The sender tag on a reply is filled only for the bot, the person themselves and other allowed people; text from a third party in the room is never copied into the prompt.
- Received media is read with the declared size as a quick check, the actual bytes as the real limit, saved under an event directory (a message handled again overwrites its own file), and directories older than 30 days are pruned at start.
- Replies stream: the first text of a turn is sent as a message and later text edits it (`m.replace`), at most every 2 s, with the full answer as the last edit. Matrix clients show edits in place, so this is the counterpart of Telegram's streamed drafts. A typing notice runs while the turn works.
- Messages, state events and redactions wait out a rate limit (429) for the time the server asks, up to 8 tries. Synapse allows 0.2 messages a second after a burst of 10 by default, and edits, reactions and redactions count, so a streamed answer reaches it. Other failures are not retried, since a send whose answer was lost may have arrived.
- Messages longer than one event allows are split; the HTML part counts against the size, as the event is encrypted whole.
- Files are sent by their real path, opened without following a final symlink and size-checked on the open file. The bot's own login, state, spool, password and recovery key files are never sent. Inline image paths in an answer are forwarded only with an image extension and image bytes. Sends are not confined to a workspace: an agent that can read a file can already quote it, and allowed people are trusted with the host.
- Working signs are reactions, as in the Delta Chat bot: ⏳ when a message is taken, 👀 when it is steered into a running turn, redacted once the answer is out. Read receipts go back only after a message reached DSH.
- Edits to a sent message are not new prompts (rel_type `m.replace` is ignored).

## Commands and choices

- Element X is the main client. Element X Android parses `/` commands only behind an unfinished feature flag, and refuses unknown ones when it is on; Element X iOS only handles `/me` and sends other `/` text as is; Element Web asks before sending an unknown `/` command. So help shows `!` (works in every client) and `/` is accepted too.
- The command list is published for autocomplete in both proposals clients have started on: MSC4332 (`org.matrix.msc4332.commands`, one state event keyed by the bot's id) and MSC4391 (`org.matrix.msc4391.command_description`, one state event per command). Element X shows neither; gomuks and tesseract do. Invocation blocks from either are read when present, the body otherwise.
- `new [name]` creates a new room in the person's Space and invites them: one room is one session, like a new Telegram topic. `reset` starts a new session in the current room (Telegram's `/new`).
- Buttons become numbered lists answered by number or reply, plus reactions the bot puts on the question itself so they are one tap away: 👍/👎 for approvals, keycap digits for up to ten single-choice options.
