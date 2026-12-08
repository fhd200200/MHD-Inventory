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
   document**. On any page, add the block **Stock balances**.
4. Give roles the permissions they need: `pm.mhd-inventory.post`, `.cancel`, `.view`
   or `.configure` (Users & Permissions > a role > System settings / plugin permissions).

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
