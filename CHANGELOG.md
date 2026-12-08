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
- Document profiles (`mhdInvDocumentProfiles`): any collection with lines can post. A profile names the lines field, status field and values, posting and document date fields, line mappings (item, warehouse, receiving warehouse, quantity, unit factor, unit cost; fields of the line or of the document), stock dimensions, move attributes, cost write-back fields and an optional condition (a NocoBase filter, such as an approval status). Profiles are checked against the collections when saved.
- API `mhdInventory`: `post`, `cancel` and `preview` documents (permissions `pm.mhd-inventory.post` and `pm.mhd-inventory.cancel`, plus view access to the document); configuration actions for profiles, transaction types, settings (closed period) and per-warehouse negative stock (permission `pm.mhd-inventory.configure`). See `docs/api.md`.
- Posting a document is one transaction: the document row is locked, its status checked, moves written, line costs written back and the status set through the repository, so "after record updated" workflows run.
- A deadlock is retried up to six times, after a short random wait (MySQL under many posts at once needed more than three).
- Posted and cancelled documents are read-only: changing or deleting them (or their lines), or setting a posting status by hand, is refused (`DOCUMENT_POSTED`, `STATUS_PROTECTED`).
- Read actions for the UI: `profileInfo`, `balances`, `moves` (permission `pm.mhd-inventory.view`) and `metadata`.
- UI: "Post to stock" and "Cancel posting" record actions (the post dialog previews the moves before posting); "Stock balances" and "Stock moves of this document" blocks; a settings page for document profiles, transaction types, the closed period, the item and warehouse collections and negative-stock warehouses. English and Arabic (right-to-left).
- Browser tests (Playwright) on a real NocoBase 2.2.53 with the release archive installed.

### Fixed

- The permission snippets were named after the plugin's package name in a real app (`pm.@mhd/plugin-inventory.post`); they are now always `pm.mhd-inventory.*`. The integration tests now load the plugin under its package name.
