# MHD Inventory

Inventory plugin for NocoBase 2.x: an immutable stock ledger, balances with
moving-average cost, and Post/Cancel for any document collection, configured
from the UI.

Status: alpha, current release 0.1.0-alpha.18 (see [CHANGELOG.md](CHANGELOG.md)). See [docs/plan.md](docs/plan.md) for the design and
[docs/api.md](docs/api.md) for the API. A user guide in Arabic, with screenshots, is in
[docs/guide-ar](docs/guide-ar/README.md).

## Using it

1. In **Settings > MHD Inventory > Document profiles**, add a profile for a document
   collection with lines (for example goods receipts): its transaction type, lines field,
   status field and values, posting date field, and which line or document fields hold
   the item, warehouse, quantity and unit cost.
2. In **Stock settings**, choose the items and warehouses collections (for names in the
   stock lists), and optionally **Stock period closed through**: a day, and no posting
   or cancel is dated on or before it. A posting is also refused when it is dated before
   the item's last move in the warehouse (`BACKDATED`). See
   [docs/api.md](docs/api.md#period-lock-and-backdating).
3. On a page with a table of those documents, add the record actions **Post to stock**
   and **Cancel posting**. In the record popup, add the block **Stock moves of this
   document**. For stock on any page, add a table of the **Stock balances** collection
   (see [Stock collections](#stock-collections)). In a document's form,
   add the column **Available stock** to its lines (a sub-table): it shows the stock of
   each line's item in its warehouse while the lines are typed, after the lines above it,
   red when a line takes more than is left. The same column works in a table of a document's lines.
   Or let the plugin make the stock pages: **Settings > MHD Inventory > Pages > Create
   inventory pages** adds an **Inventory** menu with **Stock balances** (a table of the
   Stock balances collection), **Stock ledger**
   (every move, by item, warehouse, type and dates), **Stock consistency check** and
   **Stock movement summary** (opening, in, out and closing stock of a period, per item
   and warehouse, with an Excel export), **Stock ageing** (the stock on hand in age
   ranges, with each item's last issue, to find slow-moving stock), **Reorder levels**
   and **Below reorder level**.
   On the same tab, **Make page** next to a document type makes its page: the list with
   Post and Cancel posting, the add and edit forms with the lines and **Available**, and
   the view with the document's stock moves.
   They are ordinary pages, to change in the UI editor.
4. Give roles the permissions they need. **Post to stock** and **Cancel posting** are
   collection actions, next to Add new and Edit (Users & Permissions > a role >
   Data sources > Configure): as general actions of the role, or per collection under
   Action permissions, each with a data scope (for example, only one warehouse's
   documents). Reading stock is **View** on the **Stock balances** collection, with its
   value field and no data scope (or `pm.mhd-inventory.view`); the settings are
   `pm.mhd-inventory.configure`.

5. For cost control, let the posting write the cost entries: in **Cost entries** settings,
   turn on **Post cost automatically** and choose the field for the stock move (a move
   never gets a second entry), an optional reversal field and the other fields of each
   entry. Stock and cost are written in one transaction, and a cancel writes the
   reversing entries. See [docs/api.md](docs/api.md#cost-posting). Or add a workflow on
   the **Inventory event** trigger in synchronous mode: it writes the entries inside the
   posting, and if it fails nothing is posted. Key each entry by the move's `id` with a
   unique index, so it is never written twice. The **Inventory: Post document** node
   posts from other workflows (for example on approval). See
   [docs/api.md](docs/api.md#workflows).
6. For stock from before the system, make an opening balance document (transaction type
   **OPEN**), fill its lines from Excel with the **Import** action on its lines, and post
   it. It must be the first move of each item in the warehouse, with a unit cost. See
   [docs/api.md](docs/api.md#opening-balances).
7. For a physical inventory, make a document type on the **CNT** transaction type
   (action Count): its lines give the quantity found of each item. The **Available**
   column shows the stock on the books and the difference; posting posts only the
   differences, at the moving average. See [docs/api.md](docs/api.md#physical-inventory).
8. To fill a document's lines, add sources under **Get items from** in its profile: the
   warehouse stock (for a count, the quantity left empty) or another document's lines
   with what is left of each (a receipt from a purchase order). The form's **Get items
   from** button puts them in. See [docs/api.md](docs/api.md#get-items-from).
9. For reorder levels, set the level (and, if wanted, the maximum stock) of an item in a
   warehouse on the **Reorder levels** page. **Below reorder level** lists what is under
   its level, with the quantity to order, and a workflow on the **Reorder level reached**
   trigger runs when a posting takes an item below it, for example to notify a buyer.
   The plugin makes no purchase documents. See [docs/api.md](docs/api.md#reorder-levels).
10. For freight, customs duty and other charges on goods received, make a document type
    on the **LC** transaction type (Landed cost): its lines come from the receipts with
    **Get items from**, and the charges total is spread over them by quantity, by value
    or by hand. The share of goods already issued is kept off the stock as variance. To
    change the value of stock on hand, use the **REV** type (Inventory revaluation). See
    [docs/api.md](docs/api.md#landed-costs-and-revaluation).
11. For returns, link the return to what it returns: in the profile of a return to
    supplier (an issue type) or a return from site (a receipt type), set **Return
    against** to the line's link to the receipt or issue line. The return goes back at
    that line's cost and no more than what is left of it, and the original cannot be
    cancelled while its returns are posted. See [docs/api.md](docs/api.md#returns).
12. To check the numbers, set where the cost entries are in **Cost entries** settings,
    and add the block **Stock consistency check** to a page. It shows, up to a date, any
    balance that does not match its moves and any document whose stock value does not
    match its cost entries, with an export for Excel. See
    [docs/api.md](docs/api.md#reconciliation).

## Stock collections

The stock is also in two read-only collections, database views over the plugin's
balances, so it can be used like any other data: in tables, filters, charts, exports,
and in the relations of the items and warehouses.

- **Stock balances** (`mhd_stock_balances`), like ERPNext's Bin: one row per item,
  warehouse and dimensions, with the quantity, value, unit cost and last posting date.
- **Item stock** (`mhd_item_stock`), like Odoo's quantity on hand: one row per item, the
  totals of all warehouses and the average cost.

Once the items and warehouses collections are set in **Stock settings**, both link to
them (fields `item` and `warehouse`). **Add stock fields** on the same tab adds the
reverse links: `stock` (balances) and `stock_on_hand` (item stock) to the items, and
`stock` to the warehouses, so an item's table can show its stock on hand or filter by it.
A field of that name made by someone else is left as it is.

Roles read them with the **View** permission given on each of them (Action permissions
of the role's data sources), data scope and fields included. A View on every collection
(the role's general actions) does not include them, so stock stays hidden from roles
that were not given it; `pm.mhd-inventory.view` and the other inventory permissions
include them. A View on Stock balances that includes the value field and has no data scope
also opens the plugin's blocks (Stock ledger, Stock consistency check) and the Available column. See
[docs/api.md](docs/api.md#stock-collections).

A posted document is read-only. To undo it, cancel the posting: reversing moves are
written at the original cost.

## Development

```bash
npm ci
npm run build        # dist/
npm test             # unit tests
npm run test:integration   # needs PostgreSQL or MySQL, see .env.test.example
npm run package      # release/*.tgz for Plugin Manager
scripts/e2e-app.sh /path/to/nbapp && npm run test:e2e   # browser tests
```
