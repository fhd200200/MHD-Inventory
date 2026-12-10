# MHD Inventory

Inventory plugin for NocoBase 2.x: an immutable stock ledger, balances with
moving-average cost, and Post/Cancel for any document collection, configured
from the UI.

Status: alpha. See [docs/plan.md](docs/plan.md) for the design and
[docs/api.md](docs/api.md) for the API.

## Using it

1. In **Settings > MHD Inventory > Document profiles**, add a profile for a document
   collection with lines (for example goods receipts): its transaction type, lines field,
   status field and values, posting date field, and which line or document fields hold
   the item, warehouse, quantity and unit cost.
2. In **Stock settings**, choose the items and warehouses collections (for names in the
   stock lists), and optionally a closed period.
3. On a page with a table of those documents, add the record actions **Post to stock**
   and **Cancel posting**. In the record popup, add the block **Stock moves of this
   document**. On any page, add the block **Stock balances**. In a document's form,
   add the column **Available stock** to its lines (a sub-table): it shows the stock of
   each line's item in its warehouse while the lines are typed, after the lines above it,
   red when a line takes more than is left. The same column works in a table of a document's lines.
   Or let the plugin make the stock pages: **Settings > MHD Inventory > Pages > Create
   inventory pages** adds an **Inventory** menu with **Stock balances**, **Stock ledger**
   (every move, by item, warehouse, type and dates) and **Stock consistency check**.
   On the same tab, **Make page** next to a document type makes its page: the list with
   Post and Cancel posting, the add and edit forms with the lines and **Available**, and
   the view with the document's stock moves.
   They are ordinary pages, to change in the UI editor.
4. Give roles the permissions they need. **Post to stock** and **Cancel posting** are
   collection actions, next to Add new and Edit (Users & Permissions > a role >
   Data sources > Configure): as general actions of the role, or per collection under
   Action permissions, each with a data scope (for example, only one warehouse's
   documents). Reading stock is `pm.mhd-inventory.view`, the settings
   `pm.mhd-inventory.configure`.

5. For cost control, add a workflow on the **Inventory event** trigger in synchronous
   mode: it writes the cost entries inside the posting, and if it fails nothing is
   posted. Key each entry by the move's `id` with a unique index, so it is never
   written twice. The **Inventory: Post document** node posts from other workflows
   (for example on approval). See [docs/api.md](docs/api.md#workflows).
6. For stock from before the system, make an opening balance document (transaction type
   **OPEN**), fill its lines from Excel with the **Import** action on its lines, and post
   it. It must be the first move of each item in the warehouse, with a unit cost. See
   [docs/api.md](docs/api.md#opening-balances).
7. To check the numbers, set where the cost entries are in **Consistency check** settings,
   and add the block **Stock consistency check** to a page. It shows, up to a date, any
   balance that does not match its moves and any document whose stock value does not
   match its cost entries, with an export for Excel. See
   [docs/api.md](docs/api.md#reconciliation).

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
