# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Project setup: build, Plugin Manager archive, unit and integration tests, CI and release workflows.
- Exact fixed-point arithmetic for quantities, costs and values (`src/server/engine/decimal.ts`).
- Stock ledger (`mhdInvMoves`), balances (`mhdInvBalances`), postings (`mhdInvPostings`) and transaction types (`mhdInvTransactionTypes`, with six built-in types).
- Posting engine: receive, issue, transfer and adjust at moving-average cost. The balance holds quantity and value; the last units carry all the value left, and a balance at zero quantity has zero value. Every move records the balance after it, the posting date and the document date.
- Stock dimensions split the balance; move attributes (such as the project an issue is charged to) do not.
- Post and Cancel each run in one transaction that claims the document (posted once, cancelled once), locks the balances it touches in a fixed order and retries on deadlock. A cancel reverses every move at its original value; when that would leave stock with a negative value, the difference is recorded as a variance.
- Rules: no issue above the stock (negative stock can be allowed per warehouse), no posting before an item's last move, no posting in a closed period.
- Generic REST writes to the plugin's collections are refused for every role, root included.
