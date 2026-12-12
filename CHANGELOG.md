# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-alpha.18] - 2026-12-12

### Fixed

- Cost posting wrote a many-to-one field (such as the project) to its foreign key column, so a cost collection where that field is required refused every entry (`"cost_ledger.project" is required`). It now writes the field by its name with the linked record's key, as a form does.

## [0.1.0-alpha.17] - 2026-12-12

### Added

- **Cost posting**: posting a document can write its cost entries itself, one per stock move, in the same transaction, so the stock and its cost are written together or not at all; a cancel writes the reversing entries. Set it in Inventory settings, **Cost entries** (the former **Consistency check** tab): the field for the stock move (a move never gets a second entry), an optional reversal field, and the other fields of each entry from a line attribute, a document field or a fixed value. It replaces a cost workflow on the Inventory event; new errors `COST_ALREADY_POSTED` and `COST_POSTING_FAILED`.

## [0.1.0-alpha.16] - 2026-12-12

### Changed

- The preview shows a **Variance** column when a move has one, such as a landed cost's share of goods already issued.
- CI also audits the npm packages the build copies into the plugin (exceljs, zod and their dependencies), which `npm audit --omit=dev` does not see, as they are devDependencies. The build lists them in `dist/bundled.json`; `npm run audit:bundled` fails on a high or critical advisory. One is allowed, with its reason: unzipper's Zip Slip (GHSA-2756-j7rr-9464), which exceljs 4.4.0, its latest release, uses only to read workbooks, and the plugin only writes them.

### Fixed

- A post with a preview's `planKey` is refused (`PLAN_CHANGED`) when the move's attributes (such as the project) or its variance changed since the preview, not only its quantity, cost or value. Before, a landed cost on goods already issued could post a different total than the one previewed.
- Error messages show names as they are ("A & B", not "A &amp; B") and quantities as the tables do ("75 available", not "75.0000"); amounts with two decimals.

## [0.1.0-alpha.15] - 2026-12-12

### Changed

- **Stock ageing** reads only the moves it needs: the stock on hand on the day comes from the balances less the moves after it, and the moves into stock are read newest first, a page at a time, until each row's stock is covered. On 200,000 moves it takes a quarter of the time on PostgreSQL and about 3 MB of memory instead of about 110 MB.
- **Stock movement summary** counts the opening stock back from the balances (as SAP's MB5B), instead of adding up every move before the period: about three times faster on a long history.
- Posting locks the balances of a document in one query, not one per line.
- New indexes on the cancelled posting (`mhdInvPostings.cancelsId`) and the reversed move (`mhdInvMoves.reversalOfId`), used by returns, opening balances and stock ageing. They are added when the plugin is upgraded.

### Fixed

- A quantity, cost or value too large for the database (more than 20 digits in all) is refused with a clear message (`AMOUNT_TOO_LARGE`), not a database error.

## [0.1.0-alpha.14] - 2026-12-12

### Added

- **Stock ageing**: the stock on hand on a day in age ranges (by default 0–30, 31–60, 61–90, 91–120 and over 120 days), in quantity and value, as ERPNext's Stock Ageing and Dynamics 365's Inventory aging. The stock is taken from the latest receipts back, so each part is as old as the receipt it came with; the value stays at the moving average. Each row shows its last issue, and **Not issued for** lists only the slow-moving stock (never issued: held that long), as SAP's MC46. A block, an Excel export and a page in **Create inventory pages** ([docs/api.md](docs/api.md#stock-ageing)).

- **Landed cost**: a document on a transaction type with the new `landedCost` action (built-in **LC**) adds freight, customs duty and other charges to goods already received, as ERPNext's Landed Cost Voucher and Odoo's landed costs. Its lines come from the receipts with **Get items from** (their whole quantity, from several receipts), and the charges total is spread over them by quantity, by value or by hand, each line's share written to it when posted. A charge goes to the stock as far as the goods are still on hand; the share of goods already issued is the move's variance, for the cost side to book ([docs/api.md](docs/api.md#landed-costs-and-revaluation)).
- **Inventory revaluation**: the `revalue` action (built-in **REV**) adds to, or takes off, the value of the stock on hand by each line's amount, without changing the quantity.
- **Returns**: the profile of an issue or a receipt can be a return against the lines of another document (**Return against**), as ERPNext's Return Against and Odoo's returns: a return to supplier links to receipt lines, a return from site to issue lines. Each line goes back at the cost of the line it returns, from the stock ledger, and no more than what is left of it after posted returns; the original cannot be cancelled while its returns are posted (`HAS_RETURNS`) ([docs/api.md](docs/api.md#returns)).
- **Get items from** copies fields of the source document too (`doc.warehouse`).
- Built-in transaction types a newer version ships are added when the server starts, so an upgrade has them without adding them by hand.

### Fixed

- A form whose lines link to the lines of a posted document (a landed cost to its receipt) could not be saved: the form saves the linked line with it, unchanged, and the posted document's lock refused it. A save that changes nothing now goes through; a change is still refused.

## [0.1.0-alpha.13] - 2026-12-11

### Added

- **Reorder levels**: a level, and optionally a maximum stock, per item and warehouse (the `mhd_reorder_levels` collection), as ERPNext's Re-order Level and Odoo's reordering rules. **Below reorder level** (`mhd_reorder_suggestions`, read-only) lists the items under their level, with the quantity to order up to the maximum. The **Reorder level reached** workflow trigger runs, after the posting is saved, when a posting takes an item below its level, once until it goes back up. **Create inventory pages** adds both pages once the items and warehouses collections are set in Stock settings. The plugin makes no purchase documents ([docs/api.md](docs/api.md#reorder-levels)).

## [0.1.0-alpha.12] - 2026-12-11

### Added

- **Physical inventory**: a document on a transaction type with the new `count` action (built-in **CNT**) gives the quantity found of each item; posting compares it with the stock on the books and posts only the difference, a shortage at the moving average and stock found at the average or the line's unit cost, as ERPNext's Stock Reconciliation and Odoo's inventory adjustment. The **Available** column shows the stock on the books and the difference beside each counted line. An installation from before adds the type under Transaction types ([docs/api.md](docs/api.md#physical-inventory)).
- **Get items from**: a form action that fills a document's lines from sources set in its profile: the stock of its warehouse, with the quantity left empty to be counted, or the lines of another document with what is left of each after the posted documents that took from them (a receipt from a purchase order), as ERPNext's Get Items From. A count line left empty is refused at posting (`COUNT_QTY_MISSING`) ([docs/api.md](docs/api.md#get-items-from)).

### Fixed

- Pages made by the plugin keep no title of their own, so their header follows the menu entry when it is renamed (NocoBase's page builder also saved the title in the page's settings). Create inventory pages puts right the pages it made before, unless their title was changed.

## [0.1.0-alpha.11] - 2026-12-11

### Added

- **Stock movement summary**: the stock at the start of a period, what came in, what went out and the stock at the end, in quantity and value, per item and warehouse, per item or per warehouse (as SAP's MB5B and ERPNext's Stock Balance). A cancellation lowers the column of what it reverses; per item across all warehouses, transfers are left out. A row opens its moves in the stock ledger, and the summary exports to Excel. **Create inventory pages** adds its page ([docs/api.md](docs/api.md#stock-movement-summary)).
- A user guide in Arabic, with screenshots: install, settings, pages, permissions, daily work, reports and workflows ([docs/guide-ar](docs/guide-ar/README.md)). The browser tests take its screenshots (`e2e/screens.spec.ts`, with `E2E_SCREENSHOTS=1`).
- The **Available** column has the drag handle of the other columns in the UI editor, in a form's sub-table and in a table of lines, so it can be moved.

### Changed

- Clearing the items or warehouses collection in Stock settings asks first when stock is on the books: without them, stock pages and reports show keys in place of names. Through the API, `saveSettings` refuses with `CONFIRM_CLEAR` (409) unless `confirmClear: true` is sent.

### Fixed

- `saveSettings` cleared every field the request left out, so saving only `lockedThrough` cleared the items and warehouses collections. A field left out now keeps its value; send `null` to clear it.
- A refused posting (not enough stock, a backdated move, an opening balance after other moves) named the item and warehouse by their keys. It now names them as the stock lists do; the error's details carry `itemLabel` and `warehouseLabel` next to the keys.

## [0.1.0-alpha.10] - 2026-12-11

### Fixed

- **Create inventory pages** failed to make the Stock balances page when the items or warehouses collection has more than ten fields, as on most real sites: NocoBase's page builder refused the popup of the linked item without field groups. The page now gives them, as the document pages already did.

## [0.1.0-alpha.9] - 2026-12-11

### Added

- **Stock collections**: the stock as two read-only collections, database views over the plugin's balances: **Stock balances** (`mhd_stock_balances`, per item, warehouse and dimensions, as ERPNext's Bin) and **Item stock** (`mhd_item_stock`, per item, as Odoo's quantity on hand). They work as any collection: tables, filters, sorting, export, charts, and relations to the items and warehouses set in Stock settings. Roles read them with a View permission given on each of them, with data scope and fields, or with the plugin's permissions; a View on every collection (general actions) does not include them, so no role sees stock it did not see before.
- **Add stock fields** (Stock settings): adds `stock` and `stock_on_hand` to the items collection and `stock` to the warehouses collection, so an item's table can show or filter by its stock. Fields of the same name made by someone else are left as they are.

### Changed

- **Create inventory pages** makes the Stock balances page as an ordinary table of the Stock balances collection (Filter, Refresh, Export), to change in the UI editor like any table. Pages made before keep their block.
- The **Stock balances** block is no longer offered in Add block; blocks already on pages keep working. Use a table of the Stock balances collection instead.
- Reading stock can be given in the role screen: View on the Stock balances collection, with its value field and no data scope, also opens the plugin's blocks and the Available column. `pm.mhd-inventory.view` still works.

## [0.1.0-alpha.8] - 2026-12-10

### Changed

- **Post to stock** and **Cancel posting** are now permissions of each document collection, in a role's data source permissions next to Add new and Edit, as Submit and Cancel are per document type in ERPNext. They can be given for every collection (general actions) or per collection, each with a data scope, so a storekeeper can post only their warehouse's documents; the Post and Cancel buttons then show only on the documents within the scope. Before, they were plugin-wide permissions that the role screen did not show, so they could only be set through the API. Roles set up that way keep working: `pm.mhd-inventory.post` and `.cancel` still allow posting and cancelling on every collection.
- A user who may post a collection's documents sees the **Available** column on its lines without the stock-reading permission. With a data scope on that permission, only on saved documents within the scope: a form not yet saved cannot be checked against it.

## [0.1.0-alpha.7] - 2026-12-10

### Added

- **Rewrite after-posting values** on a document profile (settings): computes again from the stock ledger what posting wrote back to posted documents (each line's unit cost and value, the document total), lists what differs, and on confirmation writes it, as ERPNext's Repost Item Valuation and SAP's correction reports do. For values written wrong by an earlier version, or a total added to a profile after its documents were posted. The moves, quantities and statuses stay as they are; posted documents stay locked to everyone else; each document's changes are logged with the user (`mhdInvValueRewrites`).

## [0.1.0-alpha.6] - 2026-12-10

### Added

- **Write the document total to** (After posting) on a document profile: a decimal number field of the document, such as an issue's total cost, that receives the total stock value of the document's moves when it is posted: the sum of the lines' values, so an adjustment's ins and outs add up rather than cancel out. It is set in the same update as the posted status, so workflows on the document run once. Cancelling leaves it as it is: the reversal is in the stock ledger, as in SAP and ERPNext. Workflows can no longer write such a total themselves, since a posted document is locked.

### Changed

- Document pages: in a form or view whose fields are not in groups, the lines take a row of their own across the form, instead of half its width.

### Fixed

- Document pages: a formula field with a decimal result, such as a line's amount, was shown as a date in the view (a NocoBase display rule for formulas covers whole numbers and doubles only). **Make page** now shows such fields as numbers.

## [0.1.0-alpha.5] - 2026-12-09

### Fixed

- **Make page** failed on a document that links to large records (such as a goods receipt with its purchase order, project and supplier): NocoBase refused the page because the popups of those records had more than ten fields without groups. The page plan now lays out the popup of each linked record of more than ten fields in a group, and of the records those link to, as NocoBase asks; a document that links to its own kind gets the groups of its own popup.

## [0.1.0-alpha.4] - 2026-12-09

### Added

- **Line condition** on a document profile: only lines whose field has one of the given values move stock, such as a goods receipt's stocked lines, while lines that go straight to site are left out. A document whose lines are all left out is posted with no moves, so its status and its workflows (cost control) still run.
- **Exchange rate** on a document profile: a field (such as `doc.fx_rate`) the unit cost is multiplied by, for documents in another currency.

## [0.1.0-alpha.3] - 2026-12-09

### Added

- Help tips: every field in the plugin's settings, forms, workflow nodes and the Cancel posting dialog, and the controls of the Stock balances, Stock ledger and Stock consistency check blocks, have a (?) tip that says what the field is for and what it changes.
- A unit test that every UI text has an Arabic translation, in Modern Standard Arabic.

### Changed

- The stock consistency check exports a real Excel file (`.xlsx`) instead of CSV: **Export to Excel** gives `stock-consistency-check-<date>.xlsx`, made on the server with the reader's access, a sheet per check, amounts as numbers, headers in the reader's language and right to left in Arabic. New action `reconcileExport` (permission `pm.mhd-inventory.view`).
- Standard terms in the UI: the "Stock reconciliation" block is now **Stock consistency check** and its settings tab **Consistency check** (in ERPNext, Stock Reconciliation is a stock count), and "Unit factor" is **Conversion factor**. Pages made before keep their titles. Action names are unchanged.
- The Arabic texts are in Modern Standard Arabic, as in the large ERP systems, and use the standard terms (البنود for lines, معامل التحويل, مراجعة تطابق المخزون).

## [0.1.0-alpha.2] - 2026-12-09

### Added

- "Available stock" column for a document's lines: in a sub-table of the document's form it shows, while the lines are typed, the stock of each line's item in its warehouse (and dimensions) left for it after the lines above it (including stock an earlier transfer line brings in), in the line's unit, as a Post applies them; red, with what the line needs, when it takes more than is left. It works in a table of a document's saved lines too. Action `available` (permission `pm.mhd-inventory.view`).
- "Stock ledger" block: every move, newest first, narrowed by item, warehouse, transaction type and posting dates, with the document's title, in and out quantities, the stock and value after each move. `moves` takes those filters (none required now) and returns `documentLabel`; new action `ledgerFilters` (permission `pm.mhd-inventory.view`).
- Default pages: **Settings > MHD Inventory > Pages > Create inventory pages** makes an "Inventory" menu with Stock balances, Stock ledger and Stock reconciliation pages, through NocoBase's page builder, so they are ordinary pages to change in the UI editor. Only missing pages are made; one that was deleted is made again. Actions `getPages` and `savePages` (permission `pm.mhd-inventory.configure`).
- Document pages: on the same tab, **Make page** for each document collection with a profile makes its page in the Inventory menu: a list with Post and Cancel posting, add and edit forms with the lines and the Available column, and a view with the document's stock moves. Edit and Delete are hidden on posted and cancelled documents, and the status is left out of the forms. A document with more than ten fields is laid out in two groups, its own fields and its lines. New action `documentPagePlan` (permission `pm.mhd-inventory.configure`); page keys `doc:<collection>` in `getPages` and `savePages`.
- A new document saved with no status starts in its profile's draft status, even when the status field has another default.

## [0.1.0-alpha.1] - 2026-12-08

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
- Posted and cancelled documents are read-only: changing or deleting them (or their lines), or setting a posting status by hand, is refused (`DOCUMENT_POSTED`, `STATUS_PROTECTED`).
- Read actions for the UI: `profileInfo`, `balances`, `moves` (permission `pm.mhd-inventory.view`) and `metadata`.
- UI: "Post to stock" and "Cancel posting" record actions (the post dialog previews the moves before posting); "Stock balances" and "Stock moves of this document" blocks; a settings page for document profiles, transaction types, the closed period, the item and warehouse collections and negative-stock warehouses. English and Arabic (right-to-left).
- Post and Cancel record actions show only where they apply: Post on a draft (enabled profile), Cancel on a posted document, each only to roles allowed to do it.
- `preview` returns a `planKey`; `post` with it is refused (`PLAN_CHANGED`) if what the preview showed changed (posting date, moves, costs, values or stock after), and the post dialog then shows the new preview.
- A profile whose collection has postings cannot be deleted, nor its lines field, status field or posted and cancelled values changed (`PROFILE_IN_USE`); disable it instead, so its posted documents stay read-only.
- Browser tests (Playwright) on a real NocoBase 2.2.53 with the release archive installed.
- Workflow trigger "Inventory event": runs on posts and cancels (filter by event, document, transaction type, cost-affecting types), with the moves and their cost. A synchronous workflow runs inside the posting's transaction and undoes the posting if it fails (`WORKFLOW_FAILED`), so cost entries and stock cannot disagree; asynchronous workflows run after the commit.
- Workflow node "Inventory: Post document": posts or cancels a document as a given user, only if that user's roles allow it.
- Opening balances: a receive transaction type can be marked as an opening balance (the built-in `OPEN` is). Its documents must be the first move of each item in the warehouse (`OPENING_NOT_FIRST`; a cancelled opening does not count) and every line needs a unit cost above zero (`OPENING_COST_MISSING`). Lines can be imported from Excel with NocoBase's Import action.
- Reconciliation report (`reconcile`, block "Stock reconciliation"): up to a date, each balance against its moves and the running balance on the last move, and each stock document's value against its entries in the cost collection (set in the new Reconciliation settings: collection, document fields, amount, date, filter, compared types and sign). It only reports; cost totals are shown only to users who may view the cost collection. Export for Excel (CSV).

### Fixed

- Error details (item, quantities, dates) were dropped by NocoBase's error handler, so messages such as "not enough stock" reached the client without their values.
- The profile editor showed a transaction type added in the same visit only after a page reload; it now loads fresh metadata each time it opens.
- Unix timestamp fields are no longer offered (or accepted) as posting or document date fields: they have no calendar day by themselves.
- A profile edit or delete at the moment of the collection's first post could miss that post. Posts take a shared lock on the profile; an edit or delete takes the exclusive lock, so it waits for them and counts their postings.
- A collection that is a document and also another profile's lines was checked only as a document; its parent's lock is checked too now.
- Record actions saw a profile change only after 30 seconds; the settings page now clears their cache.
- Two profiles whose lines are in the same collection: only one was guarded. Every profile's lines are guarded now.
- A profile's draft, posted and cancelled values must differ.
- The Enabled switch of a profile could not save (it sent the profile's id); adding a transaction type after editing one kept the old code and title; the settings forms shared field ids, so a label could point to another form's field.
- Cost write-back with a unit factor wrote the cost per base unit to the line; it is now converted to the line's unit (2,300 per t → 2.3 per kg).
- Dates with the right shape but no such day (2026-02-31) are refused as `INVALID_INPUT`.
- Numbers in exponent form (4.999999999999999e-7) were rounded while being expanded; they are now expanded exactly before the single rounding.
- Lines linked to their document through a custom source key were not guarded once the document was posted.
- MySQL deadlocks when many posts hit the same balance at once: creating a missing balance with `INSERT IGNORE` took a shared lock on an existing one, and two posts holding it deadlocked when each asked for the exclusive lock. Existing balances are now locked directly; only the first post to a new key inserts. A deadlock is retried up to five times after a short random wait.
- The permission snippets were named after the plugin's package name in a real app (`pm.@mhd/plugin-inventory.post`); they are now always `pm.mhd-inventory.*`. The integration tests now load the plugin under its package name.
