# Concepts

```text
grantor ──grant──▶ agent ──delegation──▶ delegatee ──request──▶ service
                                                                   │
                                            authorize ◀────────────┘
                                            proves every link on MOI
```

- [Identity](#identity)
- [Agents](#agents)
- [Grants](#grants)
- [Delegations](#delegations)
- [Scope](#scope)
- [Ids](#ids)
- [Resolution](#resolution)
- [Trust model](#trust-model)

## Identity

Every MOI account is an identity. Its DID is `did:moi:` followed by the account's 64 hex digits, with nothing to register. Grants and delegations name who may act by DID.

## Agents

An agent is an entry in MOI's agent registry with two accounts: its **owner** registers and manages it, and its **wallet** is the account it acts with. A grant to an agent is a grant to its wallet's DID.

A grant may name any DID, registered or not. `authorize` requires a registered, active agent by default, so pausing an agent stops it everywhere at once.

## Grants

A grant is the root of authority. Its issuer gives one or more DIDs a [scope](#scope), for one service (its `context`), until a time. The issuer is always the signer, and actions under the grant are accountable to them.

A grant can't be changed or extended. To change one, issue a new grant and revoke the old.

## Delegations

A delegation passes part of a grant, or of another delegation, to one DID. Only a holder of the parent can create one, and it must **narrow** the parent:

- each entry sits inside one parent entry: the same resource, and a subset of its actions;
- it keeps every constraint of that parent entry, at the same value or narrower, and may add more;
- it expires no later than the parent;
- the parent allows it: a grant up to its `maxDelegationDepth`, a delegation only with `canDelegate`.

| Constraint kind | Narrower means |
|---|---|
| `number` | a lower value |
| `strings` · `numbers` | fewer values |
| `string` · `boolean` · `ref` | the same value |

## Scope

A scope is a list of entries. Each entry allows actions on one resource, under constraints:

```ts
{
    resource: "payments",
    actions: ["create", "refund"],
    constraints: {
        max_amount: { kind: "number", value: 1000 },            // at most
        currency:   { kind: "string", value: "USD" },           // equal to
        recurring:  { kind: "boolean", value: false },          // equal to
        recipients: { kind: "strings", value: ["acct_1"] },     // one of
        categories: { kind: "numbers", value: [4812, 5411] },   // one of
        policy:     { kind: "ref", value: "spend-policy/v3" },  // your resolver decides
    },
}
```

A request passes an entry when the entry has its action, and the request gives a value for **every** constraint, satisfying each. A missing value fails. A list constraint accepts one value or several, each of which must be in the list.

A `number` limits each request, not a running total. The names belong to the service that checks them.

A `ref` points to something MAL doesn't interpret, such as a policy your service keeps. It takes no request value: [`authorize`](reference/verification.md#authorize) asks your resolver for that key, and refuses the request when there is none.

## Ids

```text
grt_<issuer account>_<n>
del_<delegator account>_<n>
```

Records are stored in their issuer's account and numbered there from 1, so an id says where to read its record. An id proves nothing by itself: a record is genuine only if that account stores it under that id.

## Resolution

Every check resolves the chain: from the reference it was given, it follows each parent up to the grant. Every link must:

- be stored, well-formed, unrevoked and unexpired;
- have been written by a holder of its parent;
- narrow its parent, within the grant's `maxDelegationDepth`.

If any link fails, the whole chain grants nothing. Revoking a link ends everything below it, for every verifier, as soon as the revocation commits. A record within `clockSkewSeconds` (default 30) of its expiry counts as expired, so no check depends on clocks agreeing to the second.

## Trust model

The [registry contract](reference/contract.md) enforces what a write must never get wrong: the issuer is the sender, only the issuer revokes, revocation is final, and sizes are bounded.

The SDK checks everything else, such as narrowing, holders and depth, before a write, and proves it again on every read. A record written around the SDK is visible on MOI, but it never authorizes anything.
