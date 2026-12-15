# AuthorityRegistry contract

The registry is a Coco logic at [`contracts/authority/authority_registry.coco`](../../contracts/authority/authority_registry.coco). The SDK covers all of it: read this page to audit the registry, read it without the SDK, or deploy your own.

- [Design](#design) · [Actor state](#actor-state) · [Classes](#classes) · [Endpoints](#endpoints) · [Errors](#errors) · [Events](#events) · [Limits](#limits) · [Deploy](#deploy)

## Design

- **Records live in the issuer's account.** Each account's writes touch only its own storage, so issuers never contend. The logic keeps no logic state and is called with `NoLock`.
- **The contract checks authorship, not meaning.** What it enforces, and what the SDK proves instead, is in the [trust model](../concepts.md#trust-model).
- **One encoded value per record.** PISA gives every stored field its own 32-byte key, so each record is stored as one POLO-encoded `Grant` or `Delegation`, which readers decode. Only the revocation time sits beside it, because it is the one thing that changes.

## Actor state

Stored in each issuing account:

| Field | Type | |
|---|---|---|
| `grants` | `Map[String]Bytes` | Grant id → POLO-encoded `Grant` |
| `grant_revoked_at` | `Map[String]U64` | Grant id → revocation time; set once |
| `grant_count` | `U64` | Grants issued; ids run from 1 to this |
| `delegations`, `delegation_revoked_at`, `delegation_count` | | The same, for delegations |

Ids are `grt_<issuer>_<n>` and `del_<issuer>_<n>`, where `<issuer>` is the account id in 64 lowercase hex digits, without `0x`.

## Classes

```coco
class Grant:      context String, grantees []Identifier, scope []ScopeEntry,
                  max_delegation_depth U64, created_at U64, expires_at U64
class Delegation: grant_id String, parent_id String, depth U64, delegatee Identifier,
                  scope []ScopeEntry, can_delegate Bool, created_at U64, expires_at U64
class ScopeEntry: resource String, actions []String, constraints []Constraint
class Constraint: key String, kind U64, strings []String, numbers []U64, flag Bool
```

- `kind` is 1 `string`, 2 `number`, 3 `boolean`, 4 `strings`, 5 `numbers`, 6 `ref` (stored as a string). A single string or number is stored as a one-item list. The SDK treats a value outside its kind as malformed.
- Grantees and the delegatee are stored as accounts; their DID is `did:moi:<account>`.
- `parent_id` is empty at depth 1, where the parent is the grant. The SDK reads it back as the grant id.
- The issuer isn't stored, because the id names it. Times are epoch seconds.

## Endpoints

| Endpoint | Kind | |
|---|---|---|
| `CreateGrant(context, grantees, scope, max_delegation_depth, expires_at) → grant_id` | dynamic | |
| `CreateDelegation(grant_id, parent_id, depth, delegatee, scope, can_delegate, expires_at) → delegation_id` | dynamic | Checks the ids' shape against `depth`; the SDK checks the chain |
| `RevokeGrant(grant_id)` | dynamic | Issuer only |
| `RevokeDelegation(delegation_id)` | dynamic | Issuer only |
| `GetGrant(grant_id) → (found, grant Bytes, revoked_at)` | static | |
| `GetDelegation(delegation_id) → (found, delegation Bytes, revoked_at)` | static | |

The SDK reads storage directly instead of calling the static endpoints. Storage reads need no sender account and no fuel.

There are no list endpoints. Ids are numbered, so an issuer's ids are `grt_<issuer>_1` up to `grant_count`, read from its storage, and likewise for delegations.

## Errors

| Class | SDK code |
|---|---|
| `InvalidShape` | `INVALID_SHAPE` |
| `UnknownGrant` / `UnknownDelegation` | `UNKNOWN_GRANT` / `UNKNOWN_DELEGATION` |
| `NotAuthorizedToRevoke` | `NOT_AUTHORIZED_TO_REVOKE` |
| `AlreadyRevoked` | `ALREADY_REVOKED` |

The contract lets an issuer revoke an expired record, which changes nothing; the SDK refuses to send that.

## Events

All are emitted to the issuer's account, which is the grantor or delegator, so the events don't repeat it.

| Event | Topics | Fields |
|---|---|---|
| `GrantCreated` | `grant_id` | `context` |
| `GrantRevoked` | `grant_id` | |
| `DelegationCreated` | `delegation_id`, `grant_id` | `delegatee` (an account) |
| `DelegationRevoked` | `delegation_id` | |

## Limits

The contract enforces 64 scope entries, 64 actions per entry, 32 constraints per entry, 32 grantees, depth 16 and 256 bytes of context. The SDK enforces all of [`LIMITS`](utilities.md#limits) before a write.

## Deploy

Deploy with [`Mal.deploy`](client.md#maldeploy). `Mal.connect` checks that a logic's storage layout and events match the SDK's, and refuses any other. To change the contract, see [CONTRIBUTING](../../CONTRIBUTING.md#setup).
