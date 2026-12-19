# Anagram bots

- [Bitcoin price](bitcoin-price/README.md): Bitcoin price replies from a configurable HTTPS provider, with caching and stale-price fallback.
- [Dad jokes](dad-jokes/README.md): basic DMs, private groups and public groups.
- [LNbits wallet](lnbits-wallet/README.md): balance, history, invoices and incoming-payment notifications for LNbits wallets that the operator links to Nostr identities. DMs only; receive-only invoice keys.
- [Poll bot](poll/README.md): Telegram-compatible inline buttons, private votes and personal results.
- [Telegram bridge](telegram-bridge/README.md): bridge Telegram and Anagram conversations.
- [Ollama bridge](ollama-bridge/README.md): chat with a local Ollama model from DMs and groups; allowlisted people only.

Bots run under their own Nostr identity. Invite them to private groups or share a public-group link; interactive public bots must be trusted by the group owner.

For your own buttons, see the [inline keyboard protocol](../docs/bot-keyboards.md). Keep bot keys and data directories private.

## Building a bot

Each bot must install and run from a copy of its own folder using `npm ci` and `npm start`. Include dependencies, a lockfile, `.env.example`, setup instructions, assets and locally bundled helpers with their license notices. Do not depend on the app's source or packages. Verify startup from an isolated copy. See [agent instructions](AGENTS.md).

For button rows, sizes and positioning, see the [inline keyboard layout](../docs/bot-keyboards.md#button-layout).
