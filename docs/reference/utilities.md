# Utilities

Helpers exported from `js-mal-sdk`.

| Export | |
|---|---|
| [`didOf`](#didof) · [`accountOf`](#accountof) · [`isDid`](#isdid) | Convert and check DIDs |
| [`validateGrant`](#validategrant) · [`validateDelegation`](#validatedelegation) | Run the pre-write checks offline |
| [`buildAgentCard`](#buildagentcard) | Build the card the SDK would upload |
| [`LIMITS`](#limits) | Every size limit |
| `REGISTRY_MANIFEST` | The compiled AuthorityRegistry manifest |

## `didOf`

The DID of an account: `did:moi:` and its 64 hex digits, lowercase.

```ts
didOf(account: string): DID
```

**Errors** `INVALID_ARGUMENT` for a malformed account.

**Example**

```ts
didOf("0x4F2A…31C0");
```

```json
"did:moi:4f2a…31c0"
```

## `accountOf`

The account behind a DID.

```ts
accountOf(did: string): Account
```

**Errors** `INVALID_ARGUMENT` for a malformed DID.

**Example**

```ts
accountOf("did:moi:4f2a…31c0");
```

```json
"0x4f2a…31c0"
```

## `isDid`

Whether a value is a `did:moi` DID.

```ts
isDid(value: unknown): value is DID
```

**Example**

```ts
isDid("did:moi:xyz");
```

```json
false
```

## `validateGrant`

Runs the checks `grants.create` makes before sending, without a network. A consent screen can call it as the user edits.

```ts
validateGrant(input: CreateGrantInput, now?: number): void
```

**Errors** `INVALID_SHAPE`, with `details.path` naming the field, and `INVALID_ARGUMENT`.

**Example**

```ts
validateGrant({ ...input, scope: [] });
```

```text
MalError: scope must hold 1 to 64 entries
  code: "INVALID_SHAPE"
  details: { path: "scope" }
```

## `validateDelegation`

Runs a delegation's offline checks. Given its parent, also checks that it narrows the parent.

```ts
validateDelegation(input: CreateDelegationInput, parent?: Grant | Delegation, now?: number): void
```

**Errors** `INVALID_SHAPE`, `SCOPE_ESCALATION`.

## `buildAgentCard`

Builds the agent card `agents.create` uploads. Re-exported from `js-moi-agent-registry`.

```ts
buildAgentCard(spec: AgentProtocolSpec, input: AgentCardInput): AgentCardJson
```

## `LIMITS`

The size limits every write is checked against.

| Key | Value | |
|---|---|---|
| `maxScopeEntries` | 64 | Entries in a scope |
| `maxActionsPerEntry` | 64 | Actions in an entry |
| `maxConstraintsPerEntry` | 32 | Constraints in an entry |
| `maxGrantees` | 32 | DIDs in a grant |
| `maxDelegationDepth` | 16 | Links below a grant |
| `maxStringBytes` | 256 | UTF-8 bytes in any stored string |
| `maxListValues` | 64 | Values in a `strings` or `numbers` constraint |
| `maxScopeBytes` | 16,384 | Every string in a scope, plus 8 per number |
| `maxPageSize` | 500 | Ids per `grants.list` or `delegations.list` page |
| `maxAgentPageSize` | 25 | Ids per `agents.list` page |
