# Types

Every type is exported from `js-mal-sdk`, with TSDoc. Times are epoch seconds.

- **Ids:** [`Account`](#ids) · [`DID`](#ids) · [`GrantId`](#ids) · [`DelegationId`](#ids) · [`AgentId`](#ids)
- **Scope:** [`ScopeEntry`](#scopeentry) · [`ConstraintValue`](#constraintvalue) · [`AuthorityManifest`](#authoritymanifest)
- **Records:** [`Grant`](#grant) · [`Delegation`](#delegation) · [`ResolvedAuthority`](#resolvedauthority) · [`AgentProfile`](#agentprofile)
- **Writes and lists:** [`WriteOverrides`](#writeoverrides) · [`Estimate`](#estimate) · [`Page`](#page)

## Ids

| Type | Format | Example |
|---|---|---|
| `Account` | `0x` and 64 hex digits | `0x9f3c…a1e4` |
| `DID` | `did:moi:` and 64 hex digits | `did:moi:9f3c…a1e4` |
| `GrantId` | `grt_<issuer>_<n>`: the issuer's n-th grant | `grt_9f3c…a1e4_1` |
| `DelegationId` | `del_<delegator>_<n>` | `del_4f2a…31c0_1` |
| `AuthorityId` | `GrantId \| DelegationId` | |
| `AgentId` | `agent_<n>` | `agent_1` |

The SDK accepts any case and returns lowercase.

## `ScopeEntry`

| Field | Type | Description |
|---|---|---|
| `resource` | `string` | e.g. `payments` |
| `actions` | `string[]` | e.g. `["create", "refund"]` |
| `constraints` | `Record<string, ConstraintValue>` | Limits each request must satisfy |

## `ConstraintValue`

```ts
type ConstraintValue =
    | { kind: "number"; value: number }
    | { kind: "string"; value: string }
    | { kind: "boolean"; value: boolean }
    | { kind: "strings"; value: string[] }
    | { kind: "numbers"; value: number[] }
    | { kind: "ref"; value: string };
```

What each kind allows is in [Concepts](../concepts.md#scope).

## `RefCheck`

What a `ref` resolver is given. See [`authorize`](verification.md#authorize).

| Field | Type | Description |
|---|---|---|
| `constraint` | `string` | The constraint's key |
| `value` | `string` | The reference, exactly as the authority holds it |
| `request` | `AuthorizeRequest` | The request being decided |
| `authority` | [`ResolvedAuthority`](#resolvedauthority) | The proven chain |

## `AuthorityManifest`

What a service accepts. See [Publish what you accept](../guides/verifying-a-service.md#publish-what-you-accept).

| Field | Type |
|---|---|
| `context` | `string` |
| `resources` | `Record<resource, { actions: string[]; constraints: Record<key, kind> }>` |

## `Grant`

| Field | Type | Description |
|---|---|---|
| `grantId` | `GrantId` | |
| `context` | `string` | The service it is for |
| `grantorDid` | `DID` | Who issued it, and whom actions are accountable to |
| `grantees` | `DID[]` | Who received it |
| `scope` | `ScopeEntry[]` | |
| `maxDelegationDepth` | `number` | `0` means it can't be passed on |
| `createdAt` · `expiresAt` | `number` | |
| `revokedAt` | `number \| null` | |
| `status` | `"active" \| "revoked" \| "expired"` | This record alone. `revoked` wins over `expired` |

## `Delegation`

| Field | Type | Description |
|---|---|---|
| `delegationId` | `DelegationId` | |
| `grantId` | `GrantId` | The grant at the top of the chain |
| `parentId` | `AuthorityId` | The grant at depth 1, otherwise a delegation |
| `depth` | `number` | `1` for a direct child of the grant |
| `delegatorDid` | `DID` | Who issued it |
| `delegateeDid` | `DID` | Who received it |
| `scope` | `ScopeEntry[]` | Never wider than the parent's |
| `canDelegate` | `boolean` | Whether the delegatee may pass it on |
| `createdAt` · `expiresAt` | `number` | `expiresAt` never later than the parent's |
| `revokedAt` | `number \| null` | |
| `status` | `"active" \| "revoked" \| "expired"` | This record alone |

## `ResolvedAuthority`

What a grant or delegation allows now, proven link by link.

| Field | Type | Description |
|---|---|---|
| `grantId` | `GrantId` | The grant at the top |
| `context` | `string` | The grant's |
| `grantorDid` | `DID` | The grant's issuer: whom actions are accountable to |
| `actorBinding` | `DID[]` | Who may act: the grantees, or the leaf delegation's delegatee |
| `scope` | `ScopeEntry[]` | The leaf's, which is the narrowest |
| `maxDelegationDepth` | `number` | The grant's |
| `expiresAt` | `number` | The leaf's |
| `chain` | `AuthorityId[]` | Leaf first, grant last |

## `AgentProfile`

| Field | Type | Description |
|---|---|---|
| `agentId` | `AgentId` | |
| `owner` | `Account` | Who manages it |
| `wallet` | `Account` | Who it signs as. Its DID is `didOf(wallet)` |
| `status` | `"ACTIVE" \| "PAUSED" \| "DEPRECATED"` | `DEPRECATED` (retired) is final |
| `url` · `cardUri` | `string` | Where it runs, and its card |
| `score` | `bigint` | The registry's score |
| `createdAt` · `updatedAt` | `number` | |

## `WriteOverrides`

The last argument of every grant and delegation write.

| Field | Type | Description |
|---|---|---|
| `fuelPrice` | `number` | Default: the client's `fuelPrice` |
| `fuelLimit` | `number` | Default: simulated, plus 20% |
| `feePayer` | `Wallet \| { account, sign(interaction) }` | Pays the fuel. The sender still pays storage |
| `timeoutMs` | `number` | How long to wait for the receipt. Default `120000` |

Agent writes take `AgentWriteOverrides`: `fuelPrice` and `fuelLimit` only.

## `Estimate`

| Field | Type | Description |
|---|---|---|
| `fuel` | `number` | Fuel the write will use |
| `collateral` | `bigint` | KMOI locked for its storage, in anu |

## `Page`

| Field | Type | Description |
|---|---|---|
| `items` | `T[]` | This page |
| `total` | `number` | Every match |
