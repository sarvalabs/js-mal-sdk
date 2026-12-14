# Grants

Issue, read and revoke [grants](../concepts.md#grants).

| Method | |
|---|---|
| [`grants.create`](#grantscreate) | Issue a grant |
| [`grants.create.estimate` · `grants.revoke.estimate`](#estimates) | Price a write without sending it |
| [`grants.get`](#grantsget) | Read a grant |
| [`grants.list`](#grantslist) | List the grants an account issued |
| [`grants.expiring`](#grantsexpiring) | Find active grants that are about to expire |
| [`grants.revoke`](#grantsrevoke) | End a grant and every delegation under it |

## `grants.create`

Issues a grant. It is checked before it is sent, so a refusal costs nothing.

```ts
mal.grants.create(input: CreateGrantInput, overrides?: WriteOverrides): Promise<{ grantId: GrantId; hash: string; fuelUsed: number }>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `input.context` | `string` | The service it is for, e.g. `api.example.com` |
| `input.agentId` | `string` | A registered, active agent. The grant goes to its wallet's DID. Give this or `grantees` |
| `input.grantees` | `string[]` | 1 to 32 DIDs to receive it |
| `input.scope` | `ScopeEntry[]` | What they may do. See [Scope](../concepts.md#scope) |
| `input.maxDelegationDepth` | `number` | Links allowed below it, 0 to 16. `0` means it can't be passed on |
| `input.expiresAt` | `number` | In the future. A grant can't be extended |
| `input.manifest` | `AuthorityManifest` | Optional: the scope must use only what the service [accepts](../guides/verifying-a-service.md#publish-what-you-accept) |
| `overrides` | [`WriteOverrides`](types.md#writeoverrides) | Optional fuel, fee payer and timeout settings |

**Returns**

| Field | Type | Description |
|---|---|---|
| `grantId` | `GrantId` | `grt_<issuer>_<n>` |
| `hash` | `string` | The interaction |
| `fuelUsed` | `number` | Fuel the write consumed |

**Errors**

| Code | When |
|---|---|
| `INVALID_SHAPE` | A field is malformed or out of bounds; `details.path` names it. Also a scope outside `manifest` |
| `INVALID_ARGUMENT` | Both or neither of `agentId` and `grantees` |
| `AGENT_NOT_REGISTERED` · `AGENT_NOT_ACTIVE` | `agentId` isn't registered, or isn't `ACTIVE` |
| [Sending errors](errors.md#sending) | The write couldn't be sent or confirmed |

**Example**

```ts
const { grantId } = await mal.grants.create({
    context: "api.example.com",
    agentId: "agent_1",
    scope: [{
        resource: "payments",
        actions: ["create"],
        constraints: {
            max_amount: { kind: "number", value: 1000 },
            currency: { kind: "strings", value: ["USD", "EUR"] },
        },
    }],
    maxDelegationDepth: 1,
    expiresAt: 1767830400, // a week from now
});
```

```json
{ "grantId": "grt_9f3c…a1e4_1", "hash": "0x8c41…d2f7", "fuelUsed": 3492 }
```

## Estimates

Price a create or a revoke without sending it. Each takes the same arguments as its write, and runs the same checks.

```ts
mal.grants.create.estimate(input: CreateGrantInput, overrides?: WriteOverrides): Promise<Estimate>
mal.grants.revoke.estimate(grantId: string, overrides?: WriteOverrides): Promise<Estimate>
```

**Returns** [`Estimate`](types.md#estimate).

**Errors** as the write.

**Example**

```ts
await mal.grants.create.estimate(input);
```

```json
{ "fuel": 3492, "collateral": 381000000n }
```

The collateral is 0.381 KMOI.

## `grants.get`

Reads a grant. Its `status` describes this record only; to know whether it can be used, call [`resolve`](verification.md#resolve).

```ts
mal.grants.get(grantId: string): Promise<Grant | null>
```

**Returns** [`Grant`](types.md#grant), or `null` when nothing is stored under the id.

**Errors** `INVALID_ARGUMENT` for a malformed id, `BROKEN_CHAIN` for a record the SDK can't decode.

**Example**

```ts
await mal.grants.get("grt_9f3c…a1e4_1");
```

```json
{
  "grantId": "grt_9f3c…a1e4_1",
  "grantorDid": "did:moi:9f3c…a1e4",
  "context": "api.example.com",
  "grantees": ["did:moi:4f2a…31c0"],
  "scope": [{
    "resource": "payments",
    "actions": ["create"],
    "constraints": {
      "max_amount": { "kind": "number", "value": 1000 },
      "currency": { "kind": "strings", "value": ["USD", "EUR"] }
    }
  }],
  "maxDelegationDepth": 1,
  "createdAt": 1767225600,
  "expiresAt": 1767830400,
  "revokedAt": null,
  "status": "active"
}
```

## `grants.list`

Lists the grants an account issued, oldest first.

```ts
mal.grants.list(account: string, options?: ListOptions): Promise<Page<GrantId>>
mal.grants.list(account: string, options: ListOptions & { withRecords: true }): Promise<Page<Grant>>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `account` | `string` | The issuer |
| `options.offset` | `number` | Default `0` |
| `options.limit` | `number` | 1 to 500. Default `50` |
| `options.withRecords` | `boolean` | Return each `Grant` instead of its id. Records that can't be decoded are left out; `total` still counts them |

**Returns** [`Page`](types.md#page) of grant ids, or of [`Grant`](types.md#grant)s with `withRecords`. `total` counts every grant the account issued.

**Errors** `INVALID_ARGUMENT` for a bad account or page request.

**Example**

```ts
await mal.grants.list("0x9f3c…a1e4");
```

```json
{ "items": ["grt_9f3c…a1e4_1"], "total": 1 }
```

## `grants.expiring`

Finds an account's active grants that expire before a time, soonest first. Use it to renew them: issue a new grant, then revoke the old one.

```ts
mal.grants.expiring(account: string, before: number): Promise<Grant[]>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `account` | `string` | The issuer |
| `before` | `number` | Epoch seconds |

**Returns** Active [`Grant`](types.md#grant)s that expire before `before`.

**Errors** `INVALID_ARGUMENT` for a bad account.

**Example**

```ts
await mal.grants.expiring("0x9f3c…a1e4", 1769817600); // 30 days from now
```

```json
[{ "grantId": "grt_9f3c…a1e4_1", "expiresAt": 1767830400, "status": "active", "…": "…" }]
```

## `grants.revoke`

Ends a grant and every delegation under it, for every verifier, as soon as it commits. Only the issuer can revoke, and revocation is final.

```ts
mal.grants.revoke(grantId: string, overrides?: WriteOverrides): Promise<{ hash: string; fuelUsed: number }>
```

**Returns**

| Field | Type | Description |
|---|---|---|
| `hash` | `string` | The interaction |
| `fuelUsed` | `number` | Fuel the write consumed |

**Errors**

| Code | When |
|---|---|
| `UNKNOWN_GRANT` | Nothing is stored under the id |
| `NOT_AUTHORIZED_TO_REVOKE` | The signer didn't issue it |
| `ALREADY_REVOKED` | It is already revoked |
| `GRANT_EXPIRED` | It has expired, so it is already over. Refused before sending |
| [Sending errors](errors.md#sending) | The write couldn't be sent or confirmed |

**Example**

```ts
await mal.grants.revoke("grt_9f3c…a1e4_1");
```

```json
{ "hash": "0x2b7d…41ac", "fuelUsed": 2710 }
```

Revoking it again:

```text
MalError: grt_9f3c…a1e4_1 is already revoked
  code: "ALREADY_REVOKED"
```
