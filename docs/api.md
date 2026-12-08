# API

All actions are on the `mhdInventory` resource: `POST /api/mhdInventory:<action>` with the input as JSON in `values`. Errors come back with an HTTP status and `errors[0].code`.

## Documents

Permission: `pm.mhd-inventory.post` (post, preview) or `pm.mhd-inventory.cancel` (cancel, preview), and the right to view the document under the user's roles and data scope.

| Action    | Input                                                  | Does                                                                                                                                                    |
| --------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `post`    | `collection`, `filterByTk`, `postingDate?`, `planKey?` | Checks the status (draft) and the profile's condition, writes the moves, writes the cost back to the lines, sets the status to posted. One transaction. |
| `cancel`  | `collection`, `filterByTk`, `postingDate?`, `reason?`  | Reverses every move at its original value (dated `postingDate`, default today) and sets the status to cancelled.                                        |
| `preview` | `collection`, `filterByTk`, `postingDate?`             | The moves a post would write now, with their cost. Writes nothing.                                                                                      |

The posting date is, in order: `postingDate`, the profile's posting date field, today.

`preview` also returns `planKey`, a fingerprint of its moves. Pass it to `post` to post exactly what the user saw: if the stock changed in between and the moves would differ, the post is refused with `PLAN_CHANGED` (409) and nothing is written.

## Configuration

Permission: `pm.mhd-inventory.configure`.

| Action                                     | Input                                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `listProfiles`                             | —                                                                                                                 |
| `saveProfile`                              | `collectionName`, `title`, `transactionType`, `config`, `enabled?` (creates or replaces the collection's profile) |
| `deleteProfile`                            | `collectionName` (refused with `PROFILE_IN_USE` once the collection has postings: disable the profile instead)    |
| `listTypes`                                | —                                                                                                                 |
| `saveType`                                 | `code`, `title`, `action` (`receive`, `issue`, `transfer`, `adjust`), `affectsCost?`, `enabled?`                  |
| `getSettings` / `saveSettings`             | `lockedThrough?`, `itemsCollection?`, `warehousesCollection?`                                                     |
| `listWarehouseRules` / `saveWarehouseRule` | `warehouse`, `allowNegative`                                                                                      |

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
    "unitCost": "unit_cost"
  },
  "dimensions": {},
  "attributes": { "project": "doc.project", "cost_code": "cost_code" },
  "writeBack": { "unitCost": "unit_cost", "value": "amount" }
}
```

- `factor`: base units in one line unit; the quantity is multiplied by it and the unit cost divided by it.
- `condition`: a NocoBase filter the document must match to be posted (`CONDITION_NOT_MET` otherwise).
- `dimensions` split the stock balance; `attributes` are stored on the moves only.
- Receipts need `unitCost`; transfers need `toWarehouse`.

## Error codes

| Code                                                     | Status    | Meaning                                            |
| -------------------------------------------------------- | --------- | -------------------------------------------------- |
| `INVALID_INPUT`                                          | 400       | Bad input or profile                               |
| `FORBIDDEN`                                              | 403       | The document is not visible to the user            |
| `NO_PROFILE`                                             | 404       | The collection has no enabled profile              |
| `NOT_FOUND`                                              | 404       | The document does not exist                        |
| `WRONG_STATUS`                                           | 409       | Not a draft (post) or not posted (cancel)          |
| `CONDITION_NOT_MET`                                      | 409       | The profile's condition is not met                 |
| `INSUFFICIENT_STOCK`                                     | 409       | An issue above the stock                           |
| `BACKDATED`                                              | 409       | Dated before the item's last move in the warehouse |
| `PERIOD_CLOSED`                                          | 409       | Dated in a closed period                           |
| `ALREADY_POSTED` / `ALREADY_CANCELLED` / `NOT_POSTED`    | 409       | Ledger-level duplicates                            |
| `UNKNOWN_TRANSACTION_TYPE` / `TRANSACTION_TYPE_DISABLED` | 400 / 409 | Transaction type problems                          |
