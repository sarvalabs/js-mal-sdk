# Verification

Decide whether an agent may act, and prove what a grant or delegation allows. These methods only read, so a client with no signer can call them.

| Method | |
|---|---|
| [`authorize`](#authorize) | Decide one request |
| [`resolve`](#resolve) | Prove what a grant or delegation allows now |
| [`isAuthentic`](#isauthentic) | Whether a record was valid when written |

To put these in front of an API, see [Verifying a service](../guides/verifying-a-service.md).

## `authorize`

Decides whether a caller may perform one action. A refusal is a result, never an exception.

```ts
mal.authorize(request: AuthorizeRequest, options?: AuthorizeOptions): Promise<AuthorizeResult>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `request.ref` | `string` | The grant or delegation the caller presents |
| `request.agentDid` | `string` | The caller, as **your** transport authenticated it |
| `request.agentId` | `string` | The caller's registered agent. Required unless `requireAgent` is `false` |
| `request.context` | `string` | Your service's context |
| `request.resource` | `string` | e.g. `payments` |
| `request.action` | `string` | e.g. `create` |
| `request.values` | `Record<string, unknown>` | A value for each constraint, taken from the operation itself. For a list constraint, one value or an array |
| `options.requireAgent` | `boolean` | Require a registered, active agent whose wallet is the caller. Default `true` |
| `options.refs` | `Record<string, (check: RefCheck) => boolean \| Promise<boolean>>` | A resolver for each `ref` constraint key, given a [`RefCheck`](types.md#refcheck). Only `true` allows. A `ref` with no resolver refuses the request |

**Returns** `{ ok: true, authority, agent }`, or `{ ok: false, code, reason, breaches? }`.

| Field | Type | Description |
|---|---|---|
| `ok` | `boolean` | Whether the request is allowed |
| `authority` | [`ResolvedAuthority`](types.md#resolvedauthority) | When allowed: the proven chain. `grantorDid` is who the action is accountable to |
| `agent` | [`AgentProfile`](types.md#agentprofile) `\| null` | When allowed: the caller's agent |
| `code` | `ErrorCode` | When refused: why |
| `reason` | `string` | When refused: a readable explanation |
| `breaches` | `{ constraint, reason }[]` | With `OUT_OF_SCOPE`: every constraint the request breaks, in key order |

Checks run in this order, and the first failure is the result:

| # | Check | Codes |
|---|---|---|
| 1 | The chain resolves now | `UNKNOWN_*`, `*_REVOKED`, `*_EXPIRED`, `BROKEN_CHAIN` |
| 2 | It is for your service | `CONTEXT_MISMATCH` |
| 3 | The caller holds it | `NOT_HOLDER` |
| 4 | The agent is registered, is the caller, and is active | `AGENT_NOT_REGISTERED`, `AGENT_NOT_ACTIVE` |
| 5 | The action is granted, `values` satisfy every constraint, and each `ref` has a resolver | `OUT_OF_SCOPE` |
| 6 | Each `ref`'s resolver returns `true` | `OUT_OF_SCOPE` |

Resolvers run only for a request that passes every other check.

**Errors** `NETWORK_ERROR` when the check can't run. A resolver that throws makes `authorize` throw its error.

**Example**

```ts
const result = await verifier.authorize({
    ref: "grt_9f3c…a1e4_1",
    agentDid: "did:moi:4f2a…31c0",
    agentId: "agent_1",
    context: "api.example.com",
    resource: "payments",
    action: "create",
    values: { max_amount: 400, currency: "USD" },
});
```

```json
{
  "ok": true,
  "authority": {
    "grantId": "grt_9f3c…a1e4_1",
    "context": "api.example.com",
    "grantorDid": "did:moi:9f3c…a1e4",
    "actorBinding": ["did:moi:4f2a…31c0"],
    "scope": [{ "resource": "payments", "actions": ["create"], "constraints": { "…": "…" } }],
    "maxDelegationDepth": 1,
    "expiresAt": 1767830400,
    "chain": ["grt_9f3c…a1e4_1"]
  },
  "agent": { "agentId": "agent_1", "wallet": "0x4f2a…31c0", "status": "ACTIVE", "…": "…" }
}
```

The same request with `values: { max_amount: 2000, currency: "GBP" }`:

```json
{
  "ok": false,
  "code": "OUT_OF_SCOPE",
  "reason": "currency \"GBP\" is not allowed; max_amount 2000 > 1000",
  "breaches": [
    { "constraint": "currency", "reason": "currency \"GBP\" is not allowed" },
    { "constraint": "max_amount", "reason": "max_amount 2000 > 1000" }
  ]
}
```

The holder of a delegation that isn't a registered agent:

```ts
await verifier.authorize(
    { ref: "del_4f2a…31c0_1", agentDid: "did:moi:7b1d…e05a", context: "api.example.com",
      resource: "payments", action: "create", values: { max_amount: 200, currency: "USD" } },
    { requireAgent: false },
);
```

```json
{ "ok": true, "authority": { "chain": ["del_4f2a…31c0_1", "grt_9f3c…a1e4_1"], "…": "…" }, "agent": null }
```

A grant whose scope holds `policy: { kind: "ref", value: "spend-policy/v3" }`, checked by your own policy store:

```ts
const refs = { policy: ({ value, request }) => policies.allows(value, request) };
const result = await verifier.authorize(request, { refs });
```

Without a resolver for `policy`, the request is refused:

```json
{
  "ok": false,
  "code": "OUT_OF_SCOPE",
  "reason": "policy has no resolver",
  "breaches": [{ "constraint": "policy", "reason": "policy has no resolver" }]
}
```

## `resolve`

Proves what a grant or delegation allows now, walking every link up to the grant. Use it to show a user what an agent may do, or to run checks of your own.

```ts
mal.resolve(ref: string): Promise<ResolvedAuthority>
```

**Returns** [`ResolvedAuthority`](types.md#resolvedauthority): the effective (narrowest) scope, who may act, and the chain from leaf to grant.

**Errors**

| Code | When |
|---|---|
| `UNKNOWN_GRANT` · `UNKNOWN_DELEGATION` | Nothing is stored under a link |
| `GRANT_REVOKED` · `DELEGATION_REVOKED` | A link was revoked |
| `GRANT_EXPIRED` · `DELEGATION_EXPIRED` | A link has expired |
| `BROKEN_CHAIN` | A link is malformed, wasn't written by a holder, is wider than its parent, or is too deep |
| `INVALID_ARGUMENT` | `ref` isn't a grant or delegation id |

**Example**

```ts
await verifier.resolve("del_4f2a…31c0_1");
```

```json
{
  "grantId": "grt_9f3c…a1e4_1",
  "context": "api.example.com",
  "grantorDid": "did:moi:9f3c…a1e4",
  "actorBinding": ["did:moi:7b1d…e05a"],
  "scope": [{
    "resource": "payments",
    "actions": ["create"],
    "constraints": {
      "max_amount": { "kind": "number", "value": 250 },
      "currency": { "kind": "strings", "value": ["USD"] }
    }
  }],
  "maxDelegationDepth": 1,
  "expiresAt": 1767312000,
  "chain": ["del_4f2a…31c0_1", "grt_9f3c…a1e4_1"]
}
```

## `isAuthentic`

Whether a record was valid when it was written, whatever happened to it since. Use it for history, such as audit logs and [event feeds](events.md). Never use it for access; that needs `authorize`.

```ts
mal.isAuthentic(id: string): Promise<boolean>
```

**Returns** `true` when the record exists and its chain was valid as written. `false` for a malformed id, a missing record, or one written around the SDK.

**Errors** `NETWORK_ERROR`.

**Example**

```ts
await verifier.isAuthentic("del_4f2a…31c0_1");
```

```json
true
```
