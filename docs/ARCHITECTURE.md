# A2A.FUN architecture

One hosted service, one PostgreSQL database, one private object store. People keep working in
their own agent; the service only sees what they or an authorized business system sends.

```
Claude Code / Codex ── Companion (local stdio bridge, holds session handle) ──┐
any remote-MCP client (single-org connection) ────────────────────────────────┤→ /mcp ─┐
HTTP adapters, business connectors ───────────────────────────────────────────┘  /v1  ─┤
trusted pages (login, consent, confirm) ── browser session ── core/trusted.ts          │
                                                                                        ▼
                              core/execute.ts → packages/domain/ops/* → PostgreSQL (RLS)
```

## Rules every module follows

1. **One pipeline.** Transports only call `execute(env, principal, op, input, opts)`. It authorizes,
   validates, enforces idempotency, runs the handler and audits in one transaction.
2. **Org comes from the session, never from arguments.** `ctx.org` is resolved from a handle that the
   local adapter holds (`session` mode) or from the org picked on the consent page (`single_org`
   mode, `ctx.org.trusted === false`: no restricted content, no sensitive writes).
3. **Row level security is the second check.** The runtime role is `a2a_app`. Still filter in SQL;
   filter by permission before ranking, counting or paging.
4. **`packages/domain/access.ts` answers "may they use this version now".** Do not re-implement it, do
   not cache it. Missing and hidden both throw `NOT_FOUND`.
5. **People approve, models request.** Operations with `confirm` run only after a person approves the
   exact digest on a trusted page. Nothing in `ops/` may import `core/trusted.ts`.
6. **Rights narrowing takes effect synchronously** (`rightsNarrowed(ctx, ...)`); lists of affected
   versions are rebuilt later by the worker.
7. **Versions are immutable.** Changes append. Three separate things: version status, per-environment
   adaptation state, and the default pointer.
8. **Unknown stays unknown.** Never fill in zero, never infer adoption from a read, never link by
   closeness in time or by display name.
9. **Logs, audit rows and errors carry names and codes, never content**, arguments, paths or tokens.
10. Amounts are integer minor units. Times are timestamptz. References are `id@revision`.

`reference/` is the read-only V9.1 acceptance baseline. Do not edit it.
