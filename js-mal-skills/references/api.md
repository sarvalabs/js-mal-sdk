# API

Verified against js-mal-sdk 0.1.0-rc3, in `src/mal.ts`, `src/resources/*.ts`, `src/types.ts`.

Every write on grants and delegations takes `overrides?: WriteOverrides` last and has an `.estimate(sameArgs)` returning `Estimate`. Agent writes take `overrides?: AgentWriteOverrides` and have no estimate.

## Client

```ts
Mal.connect(signerOrProvider: Signer | AbstractProvider, options?: ConnectOptions): Promise<Mal>
Mal.deploy(signer: Signer, options?: { fuelPrice?: number; storageFund?: bigint }): Promise<{ logicId: Account; hash: string }>
mal.did(): DID                                    // READ_ONLY_CLIENT without a signer
```

`ConnectOptions`: `authorityRegistryLogicId`, `agentRegistryLogicId` (both default to devnet's), `cardUploader: (cardJson: string) => Promise<string>`, `clockSkewSeconds` (30), `readConcurrency` (8), `fuelPrice` (50).

## Agents

```ts
mal.agents.create(input: CreateAgentInput): Promise<{ agentId: AgentId }>
mal.agents.get(agentId: string): Promise<AgentProfile | null>
mal.agents.list(options?: { owner?: string; offset?: number; limit?: number }): Promise<Page<AgentId>>   // limit ≤ 25
mal.agents.count(): Promise<number>
mal.agents.update(agentId: string, changes: { url?; card?; cardUri?; wallet? }): Promise<void>
mal.agents.pause(agentId: string): Promise<void>
mal.agents.resume(agentId: string): Promise<void>
mal.agents.retire(agentId: string, options?: { revokeGrants?: string[] }): Promise<{ revoked: GrantId[] }>
mal.agents.transfer(agentId: string, newOwner: string): Promise<void>
```

`CreateAgentInput` is either `{ url, cardUri, wallet }` (a card you host) or card fields plus `wallet`: `name`, `description`, `version`, `url`, `protocol`, `protocolVersion`, optional `skills`, `defaultInputModes`, `defaultOutputModes`, `capabilities`, `preferredTransport`, `iconUrl`, `documentationUrl`. Building a card needs `cardUploader`.

Only the owner changes an agent. `retire` revokes the listed grants first, then retires (final).

## Grants

```ts
mal.grants.create(input: CreateGrantInput): Promise<{ grantId: GrantId; hash: string; fuelUsed: number }>
mal.grants.get(grantId: string): Promise<Grant | null>
mal.grants.list(account: string, options?: { offset?; limit?; withRecords? }): Promise<Page<GrantId> | Page<Grant>>   // limit ≤ 500
mal.grants.expiring(account: string, before: number): Promise<Grant[]>   // active, soonest first
mal.grants.revoke(grantId: string): Promise<{ hash: string; fuelUsed: number }>
```

`CreateGrantInput`: `context`, exactly one of `agentId` or `grantees` (1–32 DIDs), `scope: ScopeEntry[]`, `maxDelegationDepth` (0–16), `expiresAt`, optional `manifest: AuthorityManifest`.

## Delegations

```ts
mal.delegations.create(input: CreateDelegationInput): Promise<{ delegationId: DelegationId; hash: string; fuelUsed: number }>
mal.delegations.get(delegationId: string): Promise<Delegation | null>
mal.delegations.list(account: string, options?: { offset?; limit?; withRecords? }): Promise<Page<DelegationId> | Page<Delegation>>
mal.delegations.revoke(delegationId: string): Promise<{ hash: string; fuelUsed: number }>
```

`CreateDelegationInput`: `parentId` (a grant or delegation the signer holds), `delegateeDid`, `scope`, `canDelegate?` (default `false`), `expiresAt`.

## Verification

```ts
mal.authorize(request: AuthorizeRequest, options?: { requireAgent?: boolean; refs?: Record<string, RefResolver> }): Promise<AuthorizeResult>
mal.resolve(ref: string): Promise<ResolvedAuthority>     // throws the resolving codes
mal.isAuthentic(id: string): Promise<boolean>
```

`AuthorizeRequest`: `ref`, `agentDid`, `agentId?`, `context`, `resource`, `action`, `values?`.

`RefResolver`: `(check: { constraint, value, request, authority }) => boolean | Promise<boolean>`; only `true` allows.
`AuthorizeResult`: `{ ok: true, authority: ResolvedAuthority, agent: AgentProfile | null }` or `{ ok: false, code, reason, breaches? }`.

## Events

```ts
mal.events.list(options: { account; fromHeight?; toHeight?; verified? }): AsyncGenerator<RecordedEvent>
mal.events.watch(options: { account; fromHeight?; verified?; intervalMs?; onError? }, onEvent): () => void   // returns stop
```

Events: `GrantCreated { grantId, grantorDid, context }`, `GrantRevoked { grantId }`, `DelegationCreated { delegationId, grantId, delegatorDid, delegateeDid }`, `DelegationRevoked { delegationId }`, each with `account`, `height` and `ixHash` (the interaction that recorded it). Logs of reverted interactions are dropped.

## Records

| Type | Fields |
|---|---|
| `Grant` | `grantId`, `context`, `grantorDid`, `grantees`, `scope`, `maxDelegationDepth`, `createdAt`, `expiresAt`, `revokedAt`, `status` |
| `Delegation` | `delegationId`, `grantId`, `parentId` (the grant at depth 1), `depth`, `delegatorDid`, `delegateeDid`, `scope`, `canDelegate`, `createdAt`, `expiresAt`, `revokedAt`, `status` |
| `ResolvedAuthority` | `grantId`, `context`, `grantorDid`, `actorBinding` (who may act), `scope` (the leaf's), `maxDelegationDepth`, `expiresAt` (the leaf's), `chain` (leaf first) |
| `AgentProfile` | `agentId`, `owner`, `wallet`, `status` (`ACTIVE` · `PAUSED` · `DEPRECATED`), `url`, `cardUri`, `score` (bigint), `createdAt`, `updatedAt` |
| `WriteOverrides` | `fuelPrice?`, `fuelLimit?` (default: simulated + 20%), `feePayer?`, `timeoutMs?` (120000) |
| `Estimate` | `fuel: number`, `collateral: bigint` (anu) |
| `Page<T>` | `items: T[]`, `total: number` |

## Ids and helpers

| | Format |
|---|---|
| `Account` | `0x` + 64 hex |
| `DID` | `did:moi:` + 64 hex (the account) |
| `GrantId` | `grt_<issuer hex>_<n>` |
| `DelegationId` | `del_<delegator hex>_<n>` |
| `AgentId` | `agent_<n>` |

`didOf(account)`, `accountOf(did)`, `isDid(value)`. `validateGrant(input, now?)` and `validateDelegation(input, parent?, now?)` run the pre-write checks offline. `buildAgentCard(spec, input)` builds the card `agents.create` uploads.
