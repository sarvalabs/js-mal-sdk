# Scope

Verified against js-mal-sdk 0.1.0-rc3, in `src/core/scope.ts`, `src/core/validate.ts`, `src/limits.ts`.

## Shape

```ts
const scope: ScopeEntry[] = [{
    resource: "payments",
    actions: ["create", "refund"],
    constraints: {
        max_amount: { kind: "number", value: 1000 },            // request value ≤ 1000
        currency:   { kind: "string", value: "USD" },           // request value === "USD"
        recurring:  { kind: "boolean", value: false },          // request value === false
        recipients: { kind: "strings", value: ["acct_1"] },     // each request value in the list
        categories: { kind: "numbers", value: [4812, 5411] },   // each request value in the list
        policy:     { kind: "ref", value: "spend-policy/v3" },  // the service's resolver decides
    },
}];
```

- Numbers in a scope are non-negative safe integers. In request `values`, a number may be a `number` or a `bigint`.
- A list constraint accepts one request value or an array; every item must be in the list.
- A `ref` is opaque to MAL and takes no request value. `authorize` passes it to the service's resolver for that key (`options.refs`) and refuses it when there is none.
- A request matches an entry when the entry has its resource and action. It passes when it gives a value for **every** constraint of that entry (a `ref` excepted) and each one is satisfied. An entry with no constraints allows its actions without limit.
- `breaches` on `OUT_OF_SCOPE` lists every broken constraint, in key order, each with a `reason` such as `max_amount 1200 > 1000`.

## Narrowing

A delegation's scope must sit inside its parent's:

- each entry matches one parent entry by resource, with a subset of its actions;
- it keeps every constraint of that parent entry, and may add more;
- each kept constraint is the same or narrower: a lower `number`, fewer `strings`/`numbers`, the same `string`/`boolean`/`ref`;
- `expiresAt` is no later than the parent's.

Wider is `SCOPE_ESCALATION`, with `details.path` naming the entry (e.g. `scope[0]`) and a `reason`.

## Designing one

- Use the service's names. If it publishes an `AuthorityManifest` (by convention at `https://<domain>/.well-known/mal.json`), pass it as `manifest` to `grants.create`, so a misspelt name fails before writing.
- One grant per `context`: `authorize` refuses a grant for another context (`CONTEXT_MISMATCH`).
- Cap a total in the service: pass the running sum as the value, or issue short-lived grants.
- Set `maxDelegationDepth` to the least the job needs; `0` forbids delegation.

## Limits (`LIMITS`)

| Key | Value |
|---|---|
| `maxScopeEntries` | 64 |
| `maxActionsPerEntry` | 64 |
| `maxConstraintsPerEntry` | 32 |
| `maxGrantees` | 32 |
| `maxDelegationDepth` | 16 |
| `maxStringBytes` | 256 (UTF-8, any stored string) |
| `maxListValues` | 64 |
| `maxScopeBytes` | 16,384 (every string, plus 8 per number) |
| `maxPageSize` | 500 |
| `maxAgentPageSize` | 25 |
