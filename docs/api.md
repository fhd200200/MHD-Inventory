# API

All actions are on the `mhdInventory` resource: `POST /api/mhdInventory:<action>` with the input as JSON in `values`. Errors come back with an HTTP status and `errors[0].code`.

## Documents

Permission: the collection action **Post to stock** (`mhdInvPost`: post, preview) or **Cancel posting** (`mhdInvCancel`: cancel) on the document's collection, within its data scope, and the right to view the document. They are set in a role's data source permissions, as general actions or per collection, like Add new or Edit; one role among the user's roles that allows it is enough. The plugin-wide `pm.mhd-inventory.post` and `pm.mhd-inventory.cancel` of earlier versions still allow them on every collection (both with preview).

| Action    | Input                                                  | Does                                                                                                                                                    |
| --------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `post`    | `collection`, `filterByTk`, `postingDate?`, `planKey?` | Checks the status (draft) and the profile's condition, writes the moves, writes the cost back to the lines, sets the status to posted. One transaction. |
| `cancel`  | `collection`, `filterByTk`, `postingDate?`, `reason?`  | Reverses every move at its original value (dated `postingDate`, default today) and sets the status to cancelled.                                        |
| `preview` | `collection`, `filterByTk`, `postingDate?`             | The moves a post would write now, with their cost. Writes nothing.                                                                                      |

The posting date is, in order: `postingDate`, the profile's posting date field, today.

`preview` also returns `planKey`, a fingerprint of its moves: quantities, costs, values, stock after, and what goes to the cost side with each move (its attributes, such as the project, and its variance). Pass it to `post` to post exactly what the user saw: if the document or the stock changed in between and the moves would differ, the post is refused with `PLAN_CHANGED` (409) and nothing is written.

## Configuration

Permission: `pm.mhd-inventory.configure`.

| Action                                     | Input                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listProfiles`                             | —                                                                                                                                                                                                                                                                                                                          |
| `saveProfile`                              | `collectionName`, `title`, `transactionType`, `config`, `enabled?` (creates or replaces the collection's profile)                                                                                                                                                                                                          |
| `deleteProfile`                            | `collectionName` (refused with `PROFILE_IN_USE` once the collection has postings: disable the profile instead)                                                                                                                                                                                                             |
| `listTypes`                                | —                                                                                                                                                                                                                                                                                                                          |
| `saveType`                                 | `code`, `title`, `action` (`receive`, `issue`, `transfer`, `adjust`, `count`: see [Physical inventory](#physical-inventory); `landedCost`, `revalue`: see [Landed costs and revaluation](#landed-costs-and-revaluation)), `affectsCost?`, `opening?` (receive only: see [Opening balances](#opening-balances)), `enabled?` |
| `getSettings` / `saveSettings`             | `lockedThrough?`, `itemsCollection?`, `warehousesCollection?`, `confirmClear?`: a field left out keeps its value, `null` clears it; clearing a collection while stock is on the books needs `confirmClear: true` (else `CONFIRM_CLEAR`, 409)                                                                               |
| `listWarehouseRules` / `saveWarehouseRule` | `warehouse`, `allowNegative`                                                                                                                                                                                                                                                                                               |
| `getReconciliation` / `saveReconciliation` | `cost` (see [Reconciliation](#reconciliation)), or `cost: null` to turn the cost check off                                                                                                                                                                                                                                 |
| `addStockFields`                           | — (see [Stock collections](#stock-collections))                                                                                                                                                                                                                                                                            |
| `stockPagePlan`                            | `pageSchemaUid` (see [Stock collections](#stock-collections))                                                                                                                                                                                                                                                              |

### Profile `config`

A field reference is a field of the line (`"quantity"`) or of the document (`"doc.warehouse"`). A many-to-one field gives the key of the record it points to.

```json
{
  "linesField": "lines",
  "statusField": "status",
  "statuses": { "draft": "draft", "posted": "posted", "cancelled": "cancelled" },
  "postingDateField": "issue_date",
  "documentDateField": "paper_date",
  "condition": { "approval_status": "approved" },
  "line": {
    "item": "item",
    "warehouse": "doc.warehouse",
    "toWarehouse": "doc.to_warehouse",
    "qty": "quantity",
    "factor": "conversion",
    "unitCost": "unit_cost",
    "exchangeRate": "doc.fx_rate",
    "amount": "amount"
  },
  "landedCost": { "total": "doc.charges_total", "allocation": "quantity", "allocationField": null },
  "returnOf": null,
  "lineCondition": { "field": "stock_mode", "values": ["stocked"] },
  "dimensions": {},
  "attributes": { "project": "doc.project", "cost_code": "cost_code" },
  "writeBack": { "unitCost": "unit_cost", "value": "amount", "documentValue": "total" },
  "getItemsFrom": [
    {
      "from": "document",
      "title": "Purchase order",
      "collection": "purchase_orders",
      "linesField": "lines",
      "condition": { "status": "approved" },
      "link": "purchase_order",
      "lineLink": "po_line",
      "qty": "quantity",
      "fields": { "item": "item", "unit_cost": "unit_price" }
    }
  ]
}
```

- `factor` (**Conversion factor** in the UI): base units in one line unit; the quantity is multiplied by it and the unit cost divided by it.
- `condition`: a NocoBase filter the document must match to be posted (`CONDITION_NOT_MET` otherwise).
- `exchangeRate` (**Exchange rate**): base currency per unit of the document's currency; the unit cost is multiplied by it. A stocked line with no rate is refused.
- `lineCondition` (**Line condition**): only lines whose field has one of the values move stock; the others are left out of the Post, the preview and the Available column (as ERPNext leaves out non-stock items). A document whose lines are all left out is posted with no moves; one with no lines at all is refused.
- `dimensions` split the stock balance; `attributes` are stored on the moves only.
- `writeBack` (**After posting**): line fields that receive each line's unit cost (per the line's unit) and stock value, and `documentValue`, a decimal number field of the document that receives the total stock value of its moves (for a transfer, the outgoing ones): the sum of the lines' values, so an adjustment's ins and outs add up rather than cancel out. The document total is set in the same update as the posted status. Cancelling leaves these fields as they are: the reversal is in the stock ledger, as in SAP and ERPNext.
- Receipts need `unitCost`; transfers need `toWarehouse`; every action but `revalue` needs `qty`.
- `amount` and `landedCost`: landed costs and revaluations, see [Landed costs and revaluation](#landed-costs-and-revaluation).
- `returnOf` (**Return against**): makes the profile a return, see [Returns](#returns).
- `getItemsFrom` (**Get items from**): where the form's Get items from button fills the lines, at most five sources. See [Get items from](#get-items-from).

## Rewrite after-posting values

Values written back after posting are copies of what the stock ledger holds: the moves
are the record. When they are wrong (written by an earlier version, or missing because
the profile's **After posting** fields were set after the document was posted), they are
written again from the ledger, as ERPNext's Repost Item Valuation and SAP's correction
reports do. The profile's **Rewrite after-posting values** button in the settings lists
them first, then writes them.

`rewriteValues` (permission `pm.mhd-inventory.configure`): input `collection`, and
`filterByTk` (one document) or `from` and `to` (posting dates, inclusive; both optional),
and `apply` (default `false`: only list). It goes through the posted documents of the
collection (cancelled ones too: their values stay those of the posting), up to 500 a run
(`truncated`), computes each value of `writeBack` from the document's posting moves, and
returns `{ applied, documents, changed, truncated, changes }`, each change being
`{ sourceId, document, lineId?, field, old, new }`. Values are compared at the field's
decimals. With `apply`, the values that differ are written through the repository, as
posting writes them, and each document's changes are
logged in `mhdInvValueRewrites` with the user. Moves, quantities and statuses are never
changed. Workflows run on the records written: the lines whose values change, and the
document when one of its own fields (the total) changes; a document whose lines alone
change is not updated itself. A profile with nothing in `writeBack` is refused
(`NO_WRITE_BACK`).

## Workflows

With the workflow plugin enabled, the plugin adds two triggers and a node.

### Trigger "Inventory event" (`mhd-inventory-event`)

Runs when a document is posted or its posting is cancelled.

| Config             | Meaning                                                |
| ------------------ | ------------------------------------------------------ |
| `kinds`            | `["post"]`, `["cancel"]` or both (required)            |
| `collections`      | Only these document collections; empty: all            |
| `transactionTypes` | Only these transaction types; empty: all               |
| `affectsCostOnly`  | Only transaction types with `affectsCost` (true/false) |

**Synchronous** workflows run inside the posting's transaction, after the moves and
the status are written. What they write commits with the posting, and if one fails
(an error, an End node with a failed status, or a node left waiting), the whole posting is undone and the
user gets `WORKFLOW_FAILED` (422) with `details.title`, `details.workflowId`,
`details.executionId` and `details.reason`. The execution stays in the workflow's
history. Use this mode for cost entries: stock and cost cannot disagree.
**Asynchronous** workflows start after the posting is committed; a failure there does
not touch the posting.

The event (`$context` in the workflow):

| Field                           | Value                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `kind`                          | `post` or `cancel`                                                                                      |
| `postingId`, `cancelsPostingId` | The posting; for a cancel, the posting it reverses                                                      |
| `sourceCollection`, `sourceId`  | The document                                                                                            |
| `transactionType`, `action`     | The transaction type and its action                                                                     |
| `affectsCost`                   | Whether the type affects cost                                                                           |
| `postingDate`, `documentDate`   | `YYYY-MM-DD` (`documentDate` is null on a cancel)                                                       |
| `reason`, `userId`              | Cancel reason; the user who posted or cancelled                                                         |
| `totalValue`                    | Sum of the moves' values, negative for an issue                                                         |
| `moves[]`                       | `id`, `lineId`, `item`, `warehouse`, `dimensions`, `attributes`, `qty`, `unitCost`, `value`, `variance` |

Numbers are decimal strings; quantities and values are negative for stock going out.
A cancel's moves are the reversal (opposite signs).

**Idempotency.** A move's `id` (and a posting's `postingId`) is unique and never
reused. A cost entry keyed by it, with a unique index on that key, cannot be written
twice: a second write fails, and in a synchronous workflow that undoes the posting
instead of duplicating the cost.

### Trigger "Reorder level reached" (`mhd-inventory-reorder`)

Runs, after the posting is committed, for each item a posting (or a cancel) takes below
its [reorder level](#reorder-levels) in a warehouse: the stock on hand was at the level
or above before, and is below it after. Staying below raises nothing more; the trigger
runs again only once the stock has gone back up to the level and down again.

| Config       | Meaning                                        |
| ------------ | ---------------------------------------------- |
| `warehouses` | Only these warehouses (their keys); empty: all |

The event (`$context`): `item`, `warehouse`, `quantity` (on hand after),
`quantityBefore`, `minQty`, `maxQty` (or null), `suggestedQty` (the maximum, or else
the level, less the stock on hand), `postingId`, `kind`, `sourceCollection` and
`sourceId`. A workflow that already ran in the chain that posted (through a Post node)
is not started again by that posting. Postings of an item with a level lock the level
first, so postings on different lots at the same time raise a drop once. Numbers are decimal strings. Use it to notify a buyer or to make a purchase
request; the plugin makes no purchase documents.

### Node "Inventory: Post document" (`mhd-inventory-post`)

Posts a document, or cancels its posting, from a workflow (for example when a request
is approved).

| Config        | Meaning                                                  |
| ------------- | -------------------------------------------------------- |
| `operation`   | `post` or `cancel`                                       |
| `collection`  | The document collection (it needs a profile)             |
| `recordId`    | The document's key, usually a variable                   |
| `userId`      | The user the node acts as, usually a variable (required) |
| `postingDate` | Optional; as in `post` and `cancel`                      |
| `reason`      | Cancel only                                              |

The node acts as `userId` with all of that user's roles: it needs `post` (or `cancel`)
permission and view access to the document, like the API. In a synchronous workflow it
joins the workflow's transaction. Refusals end the node as failed, with the error
`code`, `message` and `details` as its result; on success the result is the posting
(`postingId`, `kind`, `transactionType`, `moves`…). The posting raises its own Inventory
event; a workflow that already ran in the chain is not started again.

`allowedDocuments` (any signed-in user): input `collection`, `operation` (`post` or
`cancel`) and `keys` (up to 200 record keys); returns `{ keys }`, those of the documents
the user may view and post (or cancel) under the permission's data scope. `profileInfo`
reports `postScoped` and `cancelScoped` when the permission has a scope, so the record
buttons ask this for the rows shown and appear only where they work.

## Available stock of a document's lines

`available` (permission `pm.mhd-inventory.view`, or **Post to stock** on the collection: with a data scope, only for a saved document within it): input `collection` (a profile's
document collection) and either `filterByTk` (a saved document: its saved lines; the
user must be able to view it) or `values` (a form's values, saved or not, with the
lines field as an array; a many-to-one field may be the chosen record, `{ id, ... }`).
At most 1000 lines are read from `values`.

The lines are read through the profile's mapping, as a Post reads them, and taken in
order, as a Post applies them: each line sees the stock that the lines before it left or
brought in (a transfer into its warehouse, a receipt, a positive adjustment). For each
line:

| Field        | Meaning                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `index`      | Position of the line (0 first)                                                                                  |
| `lineId`     | The line's key once saved, else `null`                                                                          |
| `available`  | Stock of its item in its warehouse (and dimensions) left for this line, in the line's unit; `null` without both |
| `needed`     | What this line takes out, in the line's unit                                                                    |
| `difference` | A count only: the quantity found less `available` (the stock on the books), in the line's unit                  |
| `short`      | The line takes more than is left for it, in a warehouse that does not allow negative stock                      |

Receipts take nothing, so they are never short; a negative adjustment takes its
quantity. In a warehouse without negative stock, a line after a short one sees no less
than zero. A posted or cancelled document returns `{ open: false, lines: [] }`: its moves
are in the ledger. "Available" is the stock on hand; there are no reservations yet.

In the UI, the **Available stock** column shows it: in a sub-table of lines in a
document's form (while the lines are typed, before saving), and in a table of a
document's lines (its association block, such as in the document's popup). The number
is red when the line is short, with what the line needs in a tooltip. On a count it is the
stock on the books, followed by the difference the count posts: green for stock found,
red for a shortage.

## Stock ledger

`moves` (permission `pm.mhd-inventory.view`): the moves, newest first, paged (`page`,
`pageSize` up to 200). Every filter is optional:

| Input              | Narrows to                                        |
| ------------------ | ------------------------------------------------- |
| `sourceCollection` | Moves of documents of this collection             |
| `sourceId`         | Moves of this document (with `sourceCollection`)  |
| `item`             | Moves of this item                                |
| `warehouse`        | Moves in this warehouse                           |
| `transactionType`  | Moves of this transaction type (its code)         |
| `fromDate`         | Moves posted on or after this day (`YYYY-MM-DD`)  |
| `toDate`           | Moves posted on or before this day (`YYYY-MM-DD`) |

Each move comes with `itemLabel` and `warehouseLabel` (from the collections in the
settings) and `documentLabel` (the document's title field, else its key).
`ledgerFilters` gives the choices for those filters: the items and warehouses that have
a balance, and the transaction types, each as `{ value, label }`.

In the UI, the **Stock ledger** block shows it, with those filters (as ERPNext's Stock
Ledger and SAP's material documents list).

`balances` (permission `pm.mhd-inventory.view`): the balances, paged (`page`, `pageSize` up
to 200). Optional `item` and `warehouse` narrow it, and `nonZero` (default `true`) leaves
out balances with no quantity. `metadata` (permission `pm.mhd-inventory.configure`) lists
the collections with their fields, and the transaction types, for the settings screens.

## Stock movement summary

`movementSummary` (permission `pm.mhd-inventory.view`, like the stock ledger): the stock
at the start of a period, what came in, what went out, and the stock at the end, in
quantity and value (as SAP's MB5B, ERPNext's Stock Balance and Dynamics 365's Inventory
value report).

| Input             | Meaning                                                                            |
| ----------------- | ---------------------------------------------------------------------------------- |
| `fromDate`        | First day of the period (`YYYY-MM-DD`, required)                                   |
| `toDate`          | Last day of the period (required, on or after `fromDate`)                          |
| `groupBy`         | `itemWarehouse` (default), `item` or `warehouse`                                   |
| `item`            | Only this item                                                                     |
| `warehouse`       | Only this warehouse                                                                |
| `transactionType` | Only this transaction type in In and Out; opening and closing stay the whole stock |

It returns `{ fromDate, toDate, groupBy, transfersLeftOut, transactionType, items, totals,
total, truncated }`. Each item has `item`, `warehouse` (empty when the grouping leaves it
out), their labels, `opening`, `in`, `out` and `closing` (each `{ qty, value }`, In and
Out as positive amounts) and `averageCost` (closing value ÷ closing quantity, or null).
`totals` has the same figures for all rows; its `averageCost` only for one item. Up to
2,000 rows are listed (`truncated`); `total` and `totals` cover all.

- The figures are the moves' own, at their cost when posted, so the closing stock
  agrees with the stock ledger. Dimensions are added together.
- A move into stock is In, a move out is Out. A cancellation's reversing move counts
  against the column of the move it reverses, as a negative amount: a receipt posted and
  cancelled lowers In rather than adding to Out (as ERPNext leaves cancelled entries out).
- With `groupBy: "item"` and no warehouse, transfers between warehouses are left out of
  In and Out (`transfersLeftOut`): they move nothing in or out of the company's stock.
  Per warehouse they count, out of one and into the other.

`movementSummaryExport`: the same input, plus `labels` and `rtl` as for
`reconcileExport`. It answers an Excel file, `stock-movement-summary-<from>-<to>.xlsx`,
with a total row.

In the UI, the **Stock movement summary** block shows it, with those filters; a row opens
its moves in the stock ledger. **Create inventory pages** adds a page for it.

## Stock ageing

`stockAgeing` (permission `pm.mhd-inventory.view`, like the stock ledger): the age of
the stock on hand on a day, in age ranges, in quantity and value (as ERPNext's Stock
Ageing and Dynamics 365's Inventory aging), with each row's last issue, for the
slow-moving stock (as SAP's MC46).

| Input          | Meaning                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------ |
| `asOf`         | The day (`YYYY-MM-DD`, required): the stock at its end                                     |
| `ranges`       | The upper ends of the ranges in days, rising, 1 to 6 of them (default `[30, 60, 90, 120]`) |
| `groupBy`      | `itemWarehouse` (default) or `item`                                                        |
| `item`         | Only this item                                                                             |
| `warehouse`    | Only this warehouse                                                                        |
| `notIssuedFor` | Only stock not issued for at least this many days (never issued: held that long)           |

It returns `{ asOf, ranges, groupBy, notIssuedFor, transfersLeftOut, items, totals,
total, truncated }`. Each item has `item`, `warehouse` (empty per item), their labels,
`qty` and `value` on hand, `buckets` (one `{ qty, value }` per range and one for what is
older than the last), `averageAge` (days, weighted by quantity, to one decimal),
`oldestAge` (days), `lastIssue` (a date or null) and `daysSinceIssue`. `totals` has
`qty`, `value` and `buckets` for all rows. Up to 2,000 rows are listed (`truncated`).

- The stock on hand is taken from the latest moves into stock back (receipts, transfers
  in, adjustments and counts up, returns from site), so the oldest goes out first and
  each part is as old as the move it came in with. This is for the age only: the cost
  stays the moving average, and each range's value is its share of the stock value (the
  last range with stock takes the rounding).
- A move cancelled on or before the day is left out with its reversal. Dimensions are
  added together. Rows without stock on hand are left out.
- With `groupBy: "item"` and no warehouse, transfers are left out (`transfersLeftOut`):
  stock keeps the age it came into the company with. Per warehouse, a transfer is a
  move into the receiving warehouse on its date.
- `lastIssue` counts issues only: not transfers, count or adjustment shortages, nor
  returns to the supplier (issues of a profile with `returnOf`).

`stockAgeingExport`: the same input, plus `labels` and `rtl` as for `reconcileExport`.
It answers an Excel file, `stock-ageing-<asOf>.xlsx`, with a total row.

For the stock and its value on a day, use the movement summary: its closing stock for a
period that ends on that day.

## Stock collections

Two read-only collections show the stock. They are database views over the balances
table, made at start and remade when the stock settings are saved:

| Collection           | Rows                                | Fields                                                                                                  |
| -------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `mhd_stock_balances` | item, warehouse and dimensions      | `id`, `item_id`, `warehouse_id`, `dimensions`, `quantity`, `value`, `unit_cost`, `last_posting_date`    |
| `mhd_item_stock`     | item (the totals of all warehouses) | `id` (the item), `item_id`, `quantity`, `value`, `average_cost` (value / quantity), `last_posting_date` |

With `itemsCollection` and `warehousesCollection` set, they also have the relations
`item` and `warehouse` (many to one, without a foreign key constraint). They take the
standard `list` and `get`, with filters, sorting, appends and export; writes are refused.
Access is the role's View permission on each collection, with its data scope and fields,
given per collection: the role's general actions leave them out (the plugin takes them
out of the ACL's strategy resources), so a View on every collection, as in NocoBase's
Member role, does not show stock. The plugin's permissions (`pm.mhd-inventory.view`,
`.post`, `.cancel`, `.configure`) include `list` and `get` on both.

A role whose View on `mhd_stock_balances` includes the `value` field and has no data
scope may also read stock
through the plugin's actions (`balances`, `moves`, `ledgerFilters`, `reconcile`,
`movementSummary`, `stockAgeing`, their exports, and `available`), as with `pm.mhd-inventory.view`. A View limited to
other fields or to a data scope is not enough, since those actions show every balance
with its value.

`addStockFields` (configure) adds the reverse links: on the items collection `stock`
(has many `mhd_stock_balances`) and `stock_on_hand` (has one `mhd_item_stock`), on the
warehouses collection `stock` (has many `mhd_stock_balances`), all without constraints,
so items and warehouses are deleted as before. It returns `added`, `kept` (already
there) and `conflicts` (a field of that name made by someone else, left as it is).
Refused with `INVALID_INPUT` while neither collection is set.

`stockPagePlan` (configure) returns the `flowSurfaces:applyBlueprint` input for the
Stock balances page: a table of `mhd_stock_balances` with item, warehouse, quantity,
unit cost, value and last posting date, without zero rows, and the Filter, Refresh and
Export actions. With `page: "reorderLevels"` it returns the Reorder levels page (a table
of `mhd_reorder_levels` with Add new, Edit and Delete), and with
`page: "reorderSuggestions"` the Below reorder level page; both need the items and
warehouses collections (`INVALID_INPUT` otherwise).

## Default pages

In **Settings > MHD Inventory > Pages**, **Create inventory pages** makes an
**Inventory** menu with seven pages: **Stock balances**, a table of the
`mhd_stock_balances` collection; **Stock ledger**, **Stock consistency check**,
**Stock movement summary** and **Stock ageing**, each with its block; and **Reorder levels** and **Below
reorder level**, tables of the [reorder collections](#reorder-levels). It uses NocoBase's
page builder (`flowSurfaces:createMenu` and `flowSurfaces:createPage`; for the tables
`flowSurfaces:applyBlueprint` with `stockPagePlan`, then, on the read-only ones,
`flowSurfaces:removeNode` for the write actions the builder adds to a table; for the
others it saves the block as the UI editor does), so they are
ordinary pages: change them, move them, or give roles access
to them like any page. It needs the configure permission and the right to edit the UI.

Only missing pages are made. The plugin keeps the menu route of each page it made
(`getPages` and `savePages`, permission `pm.mhd-inventory.configure`); a page still
there is left as it is, with any change made to it, and a deleted one is made again.
A run that stops at any step goes on from there the next time, without a second page.
Each page's key is chosen and recorded (`planned`) before the page is made, so a page
made but not recorded is found by that key; its grid is then marked as waiting for its
block (`pending`) until the block is saved. The menu group needs neither: NocoBase gives
back the group of the same title under the same parent rather than making another.
One run makes pages at a time: each `savePages` call of a run carries its token (`run`),
which holds the pages for two minutes, renewed on each call, until the run ends
(`done: true`). Another run in that time is refused with `PAGES_BUSY` (409), so two
administrators pressing the button together cannot both make a missing page.

### Document pages

Below, the same tab lists each document collection with a profile, with **Make page**:
a page in the **Inventory** menu, named as the profile, for that collection's documents
(as ERPNext and Odoo give each document type its list and form):

- **The list**: the document's fields (up to five) and its status, with **Add new** and
  **Refresh**, and for each document **View**, **Edit**, **Delete**, **Post** and
  **Cancel posting**. Edit and Delete are hidden once a document is posted or cancelled
  (the server refuses those changes anyway), and the list has no bulk delete.
- **The add and edit forms**: the document's fields and its lines as a table, with the
  **Available** column. The status is left out: posting and cancelling set it, and a
  new document saved with no status starts in the profile's draft status.
- **The view**: the document with its status and lines, and its stock moves.

The fields are those a person fills in, in the order NocoBase lists them: fields with a
UI, less system fields (id, created and updated at and by, sort), keys behind relations,
lists of records other than the lines, and, in the lines, the link back to the document.
A document with more than ten fields, counting its status and lines, is laid out in two
groups, the document's own fields and its lines, as NocoBase asks of forms that size.
A smaller one is laid out two fields a row, with the lines on a row of their own across
the form (`fieldsLayout`).
`documentPagePlan` (`{ collection, pageSchemaUid }`, permission
`pm.mhd-inventory.configure`) returns this layout as a NocoBase page blueprint, with the
status field, statuses and lines field; the client lays it out with
`flowSurfaces:applyBlueprint`, then adds the plugin's parts where the UI editor would.
The page is recorded as `doc:<collection>` in `getPages` and `savePages`, and made,
resumed and made again like the stock pages; after that it is an ordinary page.
Records the document links to (one record each), and those they link to in turn, get
field groups in `defaults.collections` when they have more than ten fields: NocoBase
builds their popups and refuses such a popup without groups.
The plan also lists the formula fields whose result is a number (`numberFormulas`, as
`collection:path`), across the document, its lines and the records it links to: NocoBase
shows a formula field of the decimal type as a date in a view, so the client shows each
of them as a number.

## Opening balances

Stock from before the system is posted with a document whose transaction type is an
opening balance (`opening: true`; the built-in `OPEN` is one, and does not feed cost
control). It posts like any receive, with two more rules (as SAP's movement type 561
and ERPNext's opening stock):

- Every line has a unit cost above zero (`OPENING_COST_MISSING`, with the `line`).
- It is the first move of each item in its warehouse (and dimensions)
  (`OPENING_NOT_FIRST`, with the `line`, `item` and `warehouse`). Moves of a cancelled
  posting do not count, so a wrong opening can be cancelled and posted again. Two lines
  of the same item, at two costs, are fine.

The lines can come from Excel with NocoBase's **Import** action on the document's lines
(the template has the importable fields; items are matched by the field you choose,
such as their name or code). Lines cannot be added to a posted document, by import or
otherwise. After posting, close the stock period through the opening date.

## Get items from

A document form's **Get items from** action fills its lines, as ERPNext's Get Items From
and SAP's reference document in a goods movement: the user picks a source, the lines come
in, and saving is theirs. A profile lists its sources in `getItemsFrom` (the item and the
quantity must be fields of the line):

- `{ "from": "stock" }`: every item with stock (not zero) in the warehouse the form names,
  sorted by name, with the quantity left empty; dimensions the line holds are filled too,
  and dimensions of the document (`doc.*`) pick the balances of their values.
  For a count: the warehouse must be a field of the document. A count line left empty is
  refused at posting (`COUNT_QTY_MISSING`): write 0 for what was not found.
- `{ "from": "document", ... }`: the lines of a document of `collection` (its lines in
  `linesField`) that matches `condition`, with `fields` copied from each source line
  (line field: source line field; the item is needed) and the quantity set to what is
  left of `qty`: less what the posted documents of this profile took from that line (a
  landed cost gets the whole quantity: it takes nothing). A copied field may come from the
  source document with `doc.` (`"warehouse": "doc.warehouse"`).
  `lineLink`, a many-to-one field of the line to the source's lines, keeps where each
  line came from; `link`, an optional many-to-one field of the document, is set to the
  source document. Drafts and cancelled documents take nothing; lines with nothing left
  are left out. With a conversion factor (`line.factor`, a line field) copied in `fields`,
  what was taken is counted in base units and what is left is given in the source line's
  unit. A many-to-one field comes as the record it points to, as a form holds it: its key
  and title field only.

| Action            | Input                                                                          | Result                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `getItems`        | `collection`, `source` (0 first), `values` (the form's) or `sourceKey`         | `lines`, `match` (`{ field, key, foreignKey }`: what tells a line is already there), `document` (`{ field, key, value }` or null) |
| `sourceDocuments` | `collection`, `source`, `q?` (part of a text title field, else a whole number) | Up to 50 `{ key, label }`, newest first                                                                                           |

The stock source needs what the Available column needs; a document source needs the
View permission of its collection, within its data scope. `profileInfo` lists a
profile's sources (`getItemsFrom`: `index`, `from`, `title`, `collection`). In the
dialog the user chooses whether the new lines replace the form's lines or are added to
them (only those not there yet: the same item, or the same source line); lines kept from
another source document are refused, except in a landed cost, which may take the lines of
several receipts (it sets no `link`). Pages made by the plugin have the button in their
forms; it shows while the profile has sources. On another form, add it from the form's
Actions.

## Physical inventory

A document whose transaction type has the `count` action records what was found on the
shelf: each line gives the item, its warehouse and the quantity counted (zero or more).
Posting compares each line with the stock on the books and posts only the difference,
as ERPNext's Stock Reconciliation and Odoo's inventory adjustment do (SAP's physical
inventory document posts its differences the same way). The built-in type is `CNT`,
"Physical inventory". Built-in types a newer version ships are added when the server
starts.

- A shortage leaves at the moving average, as an issue does.
- Stock found comes in at the moving average, or at the line's unit cost when it has
  one. An item that has no average in the warehouse yet (never received there) needs
  the unit cost (`COUNT_COST_MISSING`, with the `line`).
- A line that matches the books moves nothing. Each item is counted once per warehouse
  (and dimensions) in a document (`INVALID_INPUT` otherwise).
- Postings cannot be dated before an item's last move (`BACKDATED`), so the stock on
  the books is the stock on the count's date. Post the count before any new move of its
  items: once an item has a later move, a count dated before it is refused.
- Cancel posting reverses the differences, at their values.

The **Available stock** column shows the stock on the books and the difference beside
each line before posting, and **Preview** lists the moves. The differences appear in the
stock ledger and the movement summary (a shortage in Out, stock found in In).

To count from a sheet, export the warehouse's rows of `mhd_stock_balances` (the Stock
balances page, filtered by warehouse), write the counted quantities, and bring the
lines in with the Import button of the count's lines, as for opening balances.

## Landed costs and revaluation

Two actions change the stock value and not the quantity: their moves have a quantity of
zero and a unit cost of zero, and the average cost follows the new value.

**Landed cost** (`landedCost`, built-in type `LC`), as ERPNext's Landed Cost Voucher,
Odoo's landed costs and SAP's subsequent delivery costs: freight, customs duty and other
charges added to goods already received. Each line names the item, the warehouse, the
quantity received (`qty`) and its share of the charges (`amount`), usually from the
receipts' lines with **Get items from** (the whole quantity, from as many receipts as
needed; copy the warehouse with `doc.warehouse` when it is on the receipt). The profile's
`landedCost` spreads the document's charges (`total`, a field of the document) over the
lines:

- `allocation`: `quantity` (by each line's quantity), `value` (by quantity × unit cost,
  from `unitCost`, which it then needs) or `manual` (the amounts as entered; with a
  `total`, they must add up to it, else `CHARGES_MISMATCH`). The default is `quantity`;
  without `landedCost`, the amounts are entered by hand.
- `allocationField`: a document field whose value (`quantity`, `value` or `manual`)
  chooses for each document instead.
- Spread, the shares are rounded to the cent, the last line with a share taking what is
  left, and written to the lines' `amount` when posted. Preview shows them.
- With an exchange rate, the amounts are in the document's currency and are multiplied
  by it.

A line's charge goes to the stock as far as the goods are still on hand: with 10 received
and 4 left, 4/10 of it. The lines of one item, warehouse and dimensions are taken
together. The share of goods already issued is the move's `variance`, for the cost side
to book (it is in the Inventory event). Cancel posting reverses the value, and the
variance.

**Revaluation** (`revalue`, built-in type `REV`, "Inventory revaluation"), as SAP's price
change and Odoo's inventory revaluation: each line's `amount` is added to the value of the
stock on hand (negative to take value off); the profile needs no quantity. An item with
no stock is refused (`NO_STOCK`), and so is a value below zero.

Both actions appear in the stock ledger and the movement summary (in In, or Out for value
taken off); the Available column has nothing to check.

## Returns

A return is linked to the document it returns, as ERPNext's **Return Against**, Odoo's
Return and SAP's movement types 122 and 651: it goes back at that document's cost, and no
more than its quantity. There is no separate action: the profile of an issue or a receipt
names, in `returnOf.lineLink`, the line's many-to-one field that points to the line it
returns.

- **Return to supplier**: an issue whose lines link to receipt lines (for example the
  `RET-SUP` type of action `issue`, `"returnOf": { "lineLink": "grn_line" }`).
- **Return from site**: a receipt whose lines link to issue lines (such as `RCV-SITE`).

The linked lines must be the lines of one other profile, of the opposite action; saving
the profile checks it. When posting (and in Preview), each stocked line:

- must have the link (`RETURN_LINK_MISSING`), to a line whose document is posted and not
  cancelled (`RETURN_NOT_POSTED`), of the same item (`RETURN_ITEM_MISMATCH`); the warehouse
  may differ;
- moves at the unit cost of that line's move in the stock ledger, whatever the line's unit
  cost says. A return to supplier never takes the stock below zero value: what the stock
  has not got is the move's `variance`. Costs added later, such as a landed cost, stay in
  the stock;
- may not take more than the line's quantity less what posted returns already took, in
  base units (`RETURN_QTY_EXCEEDED`, with `left`). The lines of one return add up.

A document with posted returns cannot be cancelled (`HAS_RETURNS`): cancel the returns
first. **Get items from** with the original document as the source fills a return with
what is left of it.

## Reorder levels

A reorder level (ERPNext's Re-order Level, Odoo's minimum of a reordering rule, SAP's
reorder point) is set per item and warehouse in the `mhd_reorder_levels` collection:
`item_id`, `warehouse_id`, `min_qty` (the level, required, not negative) and `max_qty`
(optional, not below the level), with the links `item` and `warehouse`. An item has one
level per warehouse (`DUPLICATE_REORDER_LEVEL`, 409). It is made once both the items and
warehouses collections are set in Stock settings, and takes the standard actions. While
levels are set, `saveSettings` refuses other items or warehouses collections
(`REORDER_LEVELS_IN_USE`, 409); with none set, the collection is made again for the new
ones. One level per item and warehouse is also a unique index. Change its fields' types or
delete it only through the plugin: the view reads its columns, so on PostgreSQL the
Collection Manager cannot change or drop them.

The read-only `mhd_reorder_suggestions` collection (a database view) lists the levels
whose stock on hand, all dimensions together, is below the level: `item_id`,
`warehouse_id`, `quantity` (on hand), `min_qty`, `max_qty` and `suggested_qty` (the
maximum, or else the level, less the stock on hand), with the same links.

Access: `pm.mhd-inventory.view` (and the other inventory permissions) read both;
`pm.mhd-inventory.configure` also creates, updates and deletes levels. Like the stock
collections, the suggestions are left out of a role's general actions, since they show
the stock on hand. The **Reorder level reached** trigger runs a workflow when a posting
takes an item below its level ([Workflows](#trigger-reorder-level-reached-mhd-inventory-reorder)).

## Reconciliation

Shown in the UI as the **Stock consistency check** block and the **Cost entries**
settings tab (not to be confused with ERPNext's Stock Reconciliation, a stock count).
`reconcile` (permission `pm.mhd-inventory.view`): input `asOf?` (`YYYY-MM-DD`, default
today) and `all?` (also list rows that match; default only differences). It reads and
reports; nothing is corrected, so every fix is a visible entry (as in SAP's and
ERPNext's stock-to-ledger reports). Each list holds up to 2,000 rows (`truncated`); the
counts cover everything.

**Stock against its moves** (`stock`): per item, warehouse and dimensions, as of the
date, three numbers must agree for quantity and value: the sum of the moves, the
running balance on the last move, and the balance (today's balance less the moves after
the date).

**Stock against cost** (`cost`): per stock document of the compared transaction types,
the value of its moves up to the date must equal the total of its cost entries. A
cancelled document matches when its cost entries were reversed too. Cost entries of a
document that was never posted are a difference (`posted: false`); those of a document
posted after the date, or under a type that is not compared, are left out. `status` is
`notConfigured` until a cost source is saved, and `forbidden` when the user may not view
the cost collection. Under a data scope on the cost collection only the visible entries
count, and `scoped` is true.

`reconcileExport` (permission `pm.mhd-inventory.view`): the same input, plus `labels`
(the workbook's texts in the reader's language, keyed by their English text; the client
sends them) and `rtl`. It answers an Excel file, `stock-consistency-check-<date>.xlsx`:
a sheet for the stock against its moves and, for who may read the cost entries, one for
the stock against cost. Amounts are numbers, with a filter on each header row.

The cost source (`saveReconciliation`, permission `pm.mhd-inventory.configure`):

| Field                     | Meaning                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collection`              | The cost collection, such as `cost_ledger`                                                                                                                          |
| `documentCollectionField` | Its text field holding the stock document's collection name                                                                                                         |
| `documentIdField`         | Its field holding the stock document's key (text, number or many-to-one)                                                                                            |
| `amountField`             | Its amount field                                                                                                                                                    |
| `dateField?`              | Its date field, for `asOf`; without one every entry counts                                                                                                          |
| `filter?`                 | A NocoBase filter on the entries, such as `{"entry_type": "actual"}`                                                                                                |
| `types`                   | Transaction types to compare: `{ "ISS-PRJ": "opposite" }`. `opposite`: an issue (negative in stock) is a positive cost; `same`: the cost has the stock value's sign |

The entries are written either by a cost workflow on the Inventory event (from
`sourceCollection`, `sourceId` and the moves' values) or by cost posting, below.

### Cost posting

With `posting` set on the cost source, posting a document of a type in `types` writes
its cost entries itself: one entry per stock move with a value, in the posting's
transaction, so the stock and its cost are written together or not at all (as ERPNext's
perpetual inventory, SAP's account determination and Dynamics 365's posting profiles,
which post the stock and its accounting entry in one step). A cancel writes the
reversing entries: its moves are the opposite of the posted ones, dated on the cancel.
Receipts into stock usually have no cost entry and stay out of `types`.

| Field            | Meaning                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `moveField`      | The text or number field that takes the stock move's id. Make it unique: a move never gets a second entry                         |
| `reversalField?` | A yes/no field set to true on the entries a cancel writes                                                                         |
| `values`         | Up to 50 more fields: `{ field, from, value }`, `from` being `attribute` (a line attribute of the profile), `document` or `fixed` |

Each entry also gets the document's collection and key, the amount (the move's value,
signed as `types` says) and, with `dateField`, the posting date. A many-to-one field
takes the linked record's id; an empty attribute or document field is left out, so the
collection's default applies. The entries are made through the collection's repository,
so its hooks, sequences and workflows run as for any record.

Saving refuses a field that is missing, set twice or cannot be written (a formula or a
to-many field), a formula amount field, and a value with no source. Posting refuses with
`COST_ALREADY_POSTED` when an entry already exists for one of the moves, and with
`COST_POSTING_FAILED` when an entry cannot be written (a required field left empty, a
hook that refuses it); nothing is posted in either case. Turn off the cost workflows that
wrote the same entries before turning cost posting on. A move's variance (a landed
cost's share of goods already issued) is not posted yet.

## Period lock and backdating

Two rules keep a date from changing figures already reported:

- **Period lock.** `lockedThrough` in the settings (**Stock period closed through** in the
  UI, `saveSettings`) is a day. A post, or a cancel whose reversing moves are dated on or
  before it, is refused with `PERIOD_CLOSED` (409, `details.lockedThrough`). Clear it with
  `null`. After an opening balance is posted, close the period through its date.
- **Backdating.** A posting dated before the last move of an item in a warehouse (and
  dimensions) is refused with `BACKDATED` (409, with `item`, `warehouse` and
  `lastPostingDate`), since it would change averages computed after it. It is the date of
  the posting that counts, not the date of the document. So no repost is ever needed.

Both are checked as part of the posting, so a refused post writes nothing.

## Valuation (moving average)

Stock is valued at the moving average, as SAP's price control V and ERPNext's Moving
Average. Each balance (an item in a warehouse, with its dimensions) keeps its quantity
and its total value; its unit cost is value ÷ quantity, so every balance has its own
average.

| Move              | Quantity | Value            | Qty after | Value after | Average  |
| ----------------- | -------- | ---------------- | --------- | ----------- | -------- |
| Receipt 100 at 50 | +100     | +5,000           | 100       | 5,000       | **50**   |
| Receipt 50 at 56  | +50      | +2,800           | 150       | 7,800       | **52**   |
| Issue 30          | −30      | −1,560 (30 × 52) | 120       | 6,240       | **52**   |
| Receipt 80 at 55  | +80      | +4,400           | 200       | 10,640      | **53.2** |

- **Receive**: at the line's unit cost, per base unit (the conversion factor divides it)
  and in base currency (the exchange rate multiplies it).
- **Issue**: at the average. The last units of a balance take all of its value left, so
  no rounding remains.
- **Transfer**: leaves at the source's average and comes in at the same value, which then
  sets the receiving warehouse's average.
- **Adjust**: down at the average; up at the line's unit cost, else at the average.
- **Count**: only the difference, as above (see [Physical inventory](#physical-inventory)).
- **Cancel**: reverses the original moves at their own values, not at today's average.

Rules that keep the figures consistent:

1. A balance at zero quantity has zero value.
2. With stock on hand the value never goes below zero. When a reversal would take it
   there (a dear receipt cancelled after cheaper ones were issued), the applied value is
   adjusted and the difference is kept in the move's `variance`.
3. A posting dated before the balance's last move is refused (`BACKDATED`): it would
   change averages computed after it, so no repost is ever needed.
4. Quantities have 4 decimals, unit costs 6 and values 2; all arithmetic is on exact
   integers, so rounding does not add up.

## Error codes

| Code                                                     | Status    | Meaning                                                                                       |
| -------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------- |
| `INVALID_INPUT`                                          | 400       | Bad input or profile                                                                          |
| `FORBIDDEN`                                              | 403       | The document is not visible to the user, or outside the action's scope                        |
| `NO_PROFILE`                                             | 404       | The collection has no enabled profile                                                         |
| `NOT_FOUND`                                              | 404       | The document does not exist                                                                   |
| `WRONG_STATUS`                                           | 409       | Not a draft (post) or not posted (cancel)                                                     |
| `CONDITION_NOT_MET`                                      | 409       | The profile's condition is not met                                                            |
| `INSUFFICIENT_STOCK`                                     | 409       | An issue above the stock                                                                      |
| `BACKDATED`                                              | 409       | Dated before the item's last move in the warehouse                                            |
| `PERIOD_CLOSED`                                          | 409       | Dated in a closed period                                                                      |
| `ALREADY_POSTED` / `ALREADY_CANCELLED` / `NOT_POSTED`    | 409       | Ledger-level duplicates                                                                       |
| `PLAN_CHANGED`                                           | 409       | A post with a preview's `planKey` whose moves would now differ                                |
| `DOCUMENT_POSTED`                                        | 409       | A change to a posted or cancelled document or its lines                                       |
| `STATUS_PROTECTED`                                       | 409       | A posted or cancelled status set by hand, not by Post or Cancel                               |
| `PROFILE_IN_USE`                                         | 409       | A profile of a collection with postings deleted, or its lines or status settings changed      |
| `CONFIRM_CLEAR`                                          | 409       | Items or warehouses collection cleared while stock is on the books, without `confirmClear`    |
| `PAGES_BUSY`                                             | 409       | Another run of Create inventory pages holds the pages                                         |
| `UNKNOWN_TRANSACTION_TYPE` / `TRANSACTION_TYPE_DISABLED` | 400 / 409 | Transaction type problems                                                                     |
| `COST_ALREADY_POSTED`                                    | 409       | Cost posting found an entry for one of the moves                                              |
| `COST_POSTING_FAILED`                                    | 400       | Cost posting could not write an entry                                                         |
| `WORKFLOW_FAILED`                                        | 422       | A synchronous Inventory event workflow failed                                                 |
| `OPENING_NOT_FIRST`                                      | 409       | An opening balance after other moves of the item in the warehouse                             |
| `OPENING_COST_MISSING`                                   | 400       | An opening balance line without a unit cost above zero                                        |
| `COUNT_QTY_MISSING`                                      | 400       | A count line without a counted quantity (0 is a quantity)                                     |
| `COUNT_COST_MISSING`                                     | 400       | Stock found by a count, of an item with no average cost in the warehouse, without a unit cost |
| `DUPLICATE_REORDER_LEVEL`                                | 409       | A second reorder level for the same item and warehouse                                        |
| `REORDER_LEVELS_IN_USE`                                  | 409       | Other items or warehouses collection chosen while reorder levels are set                      |
| `NO_STOCK`                                               | 409       | A revaluation of an item with no stock in the warehouse                                       |
| `CHARGES_MISMATCH`                                       | 400       | Landed cost amounts entered by hand that do not add up to the charges total                   |
| `RETURN_LINK_MISSING`                                    | 400       | A return line without the line it returns                                                     |
| `RETURN_NOT_POSTED`                                      | 409       | A return of a line whose document is not posted, or was cancelled                             |
| `RETURN_ITEM_MISMATCH`                                   | 400       | A return line whose item is not the one of the line it returns                                |
| `RETURN_QTY_EXCEEDED`                                    | 409       | A return of more than is left of the line                                                     |
| `HAS_RETURNS`                                            | 409       | Cancelling a document whose lines have posted returns                                         |
| `AMOUNT_TOO_LARGE`                                       | 400       | A quantity, cost or value with more than 20 digits in all (decimals included)                 |
| `NO_WRITE_BACK`                                          | 400       | Rewrite after-posting values of a profile that writes nothing                                 |
