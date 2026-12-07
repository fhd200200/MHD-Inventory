# Security policy

## Reporting a vulnerability

Do **not** open a public issue for a security problem. Use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) on this repository.

Please include the affected version, steps to reproduce, and the impact. You will receive an acknowledgement within 3 business days.

## Supported versions

Only the latest released version receives security fixes while the project is pre-1.0.

## Security model (planned, see docs/plan.md)

- The server is the only authority. Post and Cancel re-check permissions, the document's state and the stock rules; the client only displays what the server allows.
- Posting a document requires read access to it under the user's NocoBase roles and data scopes.
- The stock ledger and balances are written only by the plugin's engine, inside one database transaction per Post or Cancel, with row locks on the balances it changes.
- Ledger rows are never updated or deleted; a cancel writes reversing rows.
