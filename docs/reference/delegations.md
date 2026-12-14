# Delegations

Create, read and revoke [delegations](../concepts.md#delegations).

| Method | |
|---|---|
| [`delegations.create`](#delegationscreate) | Pass a narrower part on |
| [`delegations.create.estimate` · `delegations.revoke.estimate`](#estimates) | Price a write without sending it |
| [`delegations.get`](#delegationsget) | Read a delegation |
| [`delegations.list`](#delegationslist) | List the delegations an account issued |
| [`delegations.revoke`](#delegationsrevoke) | End a delegation and everything below it |

## `delegations.create`

Delegates to one DID. The whole chain above it is resolved first, and the write is refused before anything is sent unless it would resolve. The signer stores it, and pays for it.

```ts
mal.delegations.create(input: CreateDelegationInput, overrides?: WriteOverrides): Promise<{ delegationId: DelegationId; hash: string; fuelUsed: number }>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `input.parentId` | `string` | The grant or delegation it narrows. The signer must hold it |
| `input.delegateeDid` | `string` | Who receives it |
| `input.scope` | `ScopeEntry[]` | Each entry inside one parent entry, keeping all its constraints. See [Narrowing](../concepts.md#delegations) |
| `input.canDelegate` | `boolean` | May the delegatee pass it on? Default `false` |
| `input.expiresAt` | `number` | No later than the parent's |
| `overrides` | [`WriteOverrides`](types.md#writeoverrides) | Optional fuel, fee payer and timeout settings |

**Returns**

| Field | Type | Description |
|---|---|---|
| `delegationId` | `DelegationId` | `del_<delegator>_<n>` |
| `hash` | `string` | The interaction |
| `fuelUsed` | `number` | Fuel the write consumed |

**Errors**

| Code | When |
|---|---|
| `INVALID_SHAPE` | A field is malformed or out of bounds; `details.path` names it |
| `UNKNOWN_PARENT` · `PARENT_REVOKED` · `PARENT_EXPIRED` | The parent chain can't be used |
| `NOT_HOLDER` | The signer isn't a grantee of the parent, or its delegatee |
| `DEPTH_VIOLATION` | Deeper than the grant's `maxDelegationDepth` |
| `DELEGATION_NOT_PERMITTED` | The parent delegation has `canDelegate: false` |
| `SCOPE_ESCALATION` | Wider than the parent, or expires later; `details.path` says where |
| [Sending errors](errors.md#sending) | The write couldn't be sent or confirmed |

**Example**

```ts
const { delegationId } = await mal.delegations.create({
    parentId: "grt_9f3c…a1e4_1",
    delegateeDid: "did:moi:7b1d…e05a",
    scope: [{
        resource: "payments",
        actions: ["create"],
        constraints: {
            max_amount: { kind: "number", value: 250 },
            currency: { kind: "strings", value: ["USD"] },
        },
    }],
    expiresAt: 1767312000, // a day from now
});
```

```json
{ "delegationId": "del_4f2a…31c0_1", "hash": "0x6a90…c35e", "fuelUsed": 4761 }
```

Asking for more than the parent allows (`max_amount: 2000`):

```text
MalError: scope[0] constraint max_amount is wider
  code: "SCOPE_ESCALATION"
  details: { path: "scope[0]", reason: "constraint max_amount is wider" }
```

## Estimates

Price a create or a revoke without sending it. Each takes the same arguments as its write, and runs the same checks.

```ts
mal.delegations.create.estimate(input: CreateDelegationInput, overrides?: WriteOverrides): Promise<Estimate>
mal.delegations.revoke.estimate(delegationId: string, overrides?: WriteOverrides): Promise<Estimate>
```

**Returns** [`Estimate`](types.md#estimate).

**Errors** as the write.

**Example**

```ts
await mal.delegations.create.estimate(input);
```

```json
{ "fuel": 4761, "collateral": 379000000n }
```

## `delegations.get`

Reads a delegation. Its `status` describes this record only; to know whether it can be used, call [`resolve`](verification.md#resolve).

```ts
mal.delegations.get(delegationId: string): Promise<Delegation | null>
```

**Returns** [`Delegation`](types.md#delegation), or `null` when nothing is stored under the id.

**Errors** `INVALID_ARGUMENT` for a malformed id, `BROKEN_CHAIN` for a record the SDK can't decode.

**Example**

```ts
await mal.delegations.get("del_4f2a…31c0_1");
```

```json
{
  "delegationId": "del_4f2a…31c0_1",
  "delegatorDid": "did:moi:4f2a…31c0",
  "grantId": "grt_9f3c…a1e4_1",
  "parentId": "grt_9f3c…a1e4_1",
  "depth": 1,
  "delegateeDid": "did:moi:7b1d…e05a",
  "scope": [{
    "resource": "payments",
    "actions": ["create"],
    "constraints": {
      "max_amount": { "kind": "number", "value": 250 },
      "currency": { "kind": "strings", "value": ["USD"] }
    }
  }],
  "canDelegate": false,
  "createdAt": 1767225600,
  "expiresAt": 1767312000,
  "revokedAt": null,
  "status": "active"
}
```

## `delegations.list`

Lists the delegations an account issued, oldest first. Takes the same options as [`grants.list`](grants.md#grantslist).

```ts
mal.delegations.list(account: string, options?: ListOptions): Promise<Page<DelegationId>>
mal.delegations.list(account: string, options: ListOptions & { withRecords: true }): Promise<Page<Delegation>>
```

**Returns** [`Page`](types.md#page) of delegation ids, or of [`Delegation`](types.md#delegation)s with `withRecords`.

**Errors** `INVALID_ARGUMENT` for a bad account or page request.

**Example**

```ts
await mal.delegations.list("0x4f2a…31c0");
```

```json
{ "items": ["del_4f2a…31c0_1"], "total": 1 }
```

## `delegations.revoke`

Ends a delegation and everything below it. Only its delegator can revoke it. To cut a link someone else wrote under your grant, revoke the nearest link you issued.

```ts
mal.delegations.revoke(delegationId: string, overrides?: WriteOverrides): Promise<{ hash: string; fuelUsed: number }>
```

**Returns** `{ hash, fuelUsed }`, as [`grants.revoke`](grants.md#grantsrevoke).

**Errors**

| Code | When |
|---|---|
| `UNKNOWN_DELEGATION` | Nothing is stored under the id |
| `NOT_AUTHORIZED_TO_REVOKE` | The signer didn't issue it |
| `ALREADY_REVOKED` | It is already revoked |
| `DELEGATION_EXPIRED` | It has expired, so it is already over. Refused before sending |
| [Sending errors](errors.md#sending) | The write couldn't be sent or confirmed |

**Example**

```ts
await mal.delegations.revoke("del_4f2a…31c0_1");
```
