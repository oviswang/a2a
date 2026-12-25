# Loomore → A2A.FUN, one way

**Status: this has never been connected to a real Loomore system.** The column names are assumptions, and the
only row it has seen is the made-up one in `example/`. Before real use, someone with access must confirm the
export format, the approved series, and what "accepted" and a ledger revision mean there.

It turns one approved export row into one signed business event. It cannot read works, chats or accounts,
and it has no code that writes to Loomore.

```sh
# Print the signed request. Nothing is sent.
A2A_CONNECTOR_SECRET=... node connectors/loomore/cli.mjs --series demo-series --row connectors/loomore/example/row.json
# Send it to a stub on this machine. Other hosts are refused.
A2A_CONNECTOR_SECRET=... node connectors/loomore/cli.mjs --series demo-series --row row.json --to http://127.0.0.1:8080/v1/connectors/<id>/events
```

- An owner approves the connection first (`create_connector`) and reads the key once on the trusted page.
- Columns: `series`, `work_alias`, `cut_revision`, `ledger_revision`, `verdict` (required); `review_ref`,
  `rubric_rev`, `reviewed_at`, `rework_minutes` (optional). Any other column stops the row.
- `ledger_revision` must rise each time Loomore changes its verdict on the same cut.
- An accepted verdict proves the delivery was accepted. It does not show which method was used.
- Internal scores are not audience retention or income, and are not sent.
