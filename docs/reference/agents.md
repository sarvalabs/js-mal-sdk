# Agents

Register and manage [agents](../concepts.md#agents) in MOI's agent registry. Only an agent's owner can change it.

| Method | |
|---|---|
| [`agents.create`](#agentscreate) | Register an agent |
| [`agents.get`](#agentsget) | Read an agent's profile |
| [`agents.list`](#agentslist) | List agents, by owner |
| [`agents.count`](#agentscount) | Count every agent |
| [`agents.update`](#agentsupdate) | Change the card, URL or wallet |
| [`agents.pause`](#agentspause) · [`agents.resume`](#agentsresume) | Switch an agent off and on |
| [`agents.retire`](#agentsretire) | Revoke its grants and retire it for good |
| [`agents.transfer`](#agentstransfer) | Hand ownership to another account |

## `agents.create`

Registers an agent. The SDK builds its card and uploads it with the client's `cardUploader`, unless you pass a `cardUri` you host yourself.

```ts
mal.agents.create(input: CreateAgentInput, overrides?: AgentWriteOverrides): Promise<{ agentId: AgentId }>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `input.wallet` | `string` | The account the agent signs with |
| `input.url` | `string` | Where the agent runs |
| `input.cardUri` | `string` | A card you host. Give this, or the card fields below |
| `input.name` · `description` · `version` | `string` | Card fields |
| `input.protocol` · `protocolVersion` | `string` | e.g. `"a2a"` and `"0.3.0"`, or `"mcp"` and `"2025-06-18"` |
| `input.skills` | `AgentSkillInput[]` | Optional: `{ id, name, description, tags?, examples? }` |
| `input.defaultInputModes` · `defaultOutputModes` · `capabilities` · `preferredTransport` · `iconUrl` · `documentationUrl` | | Optional card fields |
| `overrides` | `{ fuelPrice?, fuelLimit? }` | Optional fuel settings |

**Returns**

| Field | Type | Description |
|---|---|---|
| `agentId` | `AgentId` | `agent_<n>`, assigned by the registry |

**Errors**

| Code | When |
|---|---|
| `UPLOADER_REQUIRED` | A card must be built and no `cardUploader` is set |
| `UPLOAD_FAILED` | The `cardUploader` threw |
| `AGENT_LIMIT` | The owner already has 500 agents |

**Example**

```ts
const { agentId } = await mal.agents.create({
    name: "Payments Agent",
    description: "Creates payments",
    version: "1.0.0",
    url: "https://agent.example.com",
    protocol: "a2a",
    protocolVersion: "0.3.0",
    wallet: "0x4f2a…31c0",
});
```

```json
{ "agentId": "agent_1" }
```

With a card you host, nothing is uploaded:

```ts
await mal.agents.create({ url: "https://agent.example.com", cardUri: "ipfs://bafy…", wallet: "0x4f2a…31c0" });
```

## `agents.get`

Reads an agent's profile.

```ts
mal.agents.get(agentId: string): Promise<AgentProfile | null>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `agentId` | `string` | e.g. `agent_1` |

**Returns** [`AgentProfile`](types.md#agentprofile), or `null` when the agent isn't registered.

**Errors** `INVALID_ARGUMENT` for a malformed id.

**Example**

```ts
await mal.agents.get("agent_1");
```

```json
{
  "agentId": "agent_1",
  "owner": "0x9f3c…a1e4",
  "wallet": "0x4f2a…31c0",
  "status": "ACTIVE",
  "url": "https://agent.example.com",
  "cardUri": "ipfs://bafy…",
  "score": 0n,
  "createdAt": 1767225600,
  "updatedAt": 1767225600
}
```

## `agents.list`

Lists agents, oldest first.

```ts
mal.agents.list(options?: AgentListOptions): Promise<Page<AgentId>>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `options.owner` | `string` | Only this account's agents |
| `options.offset` | `number` | Default `0` |
| `options.limit` | `number` | 1 to 25, the registry's own cap. Default `25` |

**Returns** [`Page`](types.md#page) of agent ids.

**Errors** `INVALID_ARGUMENT` for a bad page request.

**Example**

```ts
await mal.agents.list({ owner: "0x9f3c…a1e4" });
```

```json
{ "items": ["agent_1"], "total": 1 }
```

## `agents.count`

Counts every registered agent.

```ts
mal.agents.count(): Promise<number>
```

**Example**

```ts
await mal.agents.count();
```

```json
1
```

## `agents.update`

Changes an agent's card, URL or wallet. A card change and a wallet change are separate writes.

```ts
mal.agents.update(agentId: string, changes: UpdateAgentInput, overrides?: AgentWriteOverrides): Promise<void>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `agentId` | `string` | An agent the signer owns |
| `changes.url` | `string` | A new URL |
| `changes.card` | `AgentCard` | A new card to build and upload. Give this or `cardUri` |
| `changes.cardUri` | `string` | A card you host |
| `changes.wallet` | `string` | A new wallet |

> **A new wallet is a new identity.** Grants are bound to the old wallet's DID, so they stop passing `authorize` for this agent. Issue new grants after changing it.

**Errors** the [owner checks](#owner-checks), `INVALID_ARGUMENT` when both `card` and `cardUri` are given, `UPLOADER_REQUIRED`, `UPLOAD_FAILED`.

**Example**

```ts
await mal.agents.update("agent_1", { url: "https://agent.example.com/v2" });
```

## `agents.pause`

Switches an agent off. A paused agent fails `authorize` with `AGENT_NOT_ACTIVE`.

```ts
mal.agents.pause(agentId: string, overrides?: AgentWriteOverrides): Promise<void>
```

**Errors** the [owner checks](#owner-checks).

**Example**

```ts
await mal.agents.pause("agent_1");
await verifier.authorize(request);
```

```json
{ "ok": false, "code": "AGENT_NOT_ACTIVE", "reason": "agent_1 is PAUSED" }
```

## `agents.resume`

Switches a paused agent back on.

```ts
mal.agents.resume(agentId: string, overrides?: AgentWriteOverrides): Promise<void>
```

**Errors** the [owner checks](#owner-checks).

**Example**

```ts
await mal.agents.resume("agent_1");
```

## `agents.retire`

Revokes the grants you list, then retires the agent. Retiring is final. Revocations go first, so a failure part-way leaves less access, never more.

```ts
mal.agents.retire(agentId: string, options?: { revokeGrants?: string[] }, overrides?: AgentWriteOverrides): Promise<{ revoked: GrantId[] }>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `agentId` | `string` | An agent the signer owns |
| `options.revokeGrants` | `string[]` | Grants to revoke first. Only ones the signer issued |

**Returns**

| Field | Type | Description |
|---|---|---|
| `revoked` | `GrantId[]` | The grants this call revoked. Ones already revoked or expired are skipped |

**Errors** the [owner checks](#owner-checks), and [`grants.revoke`](grants.md#grantsrevoke) errors.

**Example**

```ts
await mal.agents.retire("agent_1", { revokeGrants: ["grt_9f3c…a1e4_1"] });
```

```json
{ "revoked": ["grt_9f3c…a1e4_1"] }
```

## `agents.transfer`

Hands an agent to another owner. Its grants keep working: they follow its wallet, not its owner.

```ts
mal.agents.transfer(agentId: string, newOwner: string, overrides?: AgentWriteOverrides): Promise<void>
```

**Errors** the [owner checks](#owner-checks), `INVALID_ARGUMENT` when `newOwner` already owns it, `AGENT_LIMIT` when `newOwner` has 500 agents.

**Example**

```ts
await mal.agents.transfer("agent_1", "0x6e0a…77b2");
```

## Owner checks

Every write except `create` first checks the agent, so a refused write costs nothing.

| Code | When |
|---|---|
| `READ_ONLY_CLIENT` | The client has no signer |
| `AGENT_NOT_REGISTERED` | No such agent |
| `NOT_OWNER` | The signer doesn't own it |
| `AGENT_DEPRECATED` | It is retired |

Agent writes go through [`js-moi-agent-registry`](https://www.npmjs.com/package/js-moi-agent-registry). They take `{ fuelPrice, fuelLimit }` only, with no fee payer and no `.estimate`, and they return no interaction hash. They write to the registry that package is configured for: devnet's, or `MOI_AGENT_REGISTRY_LOGIC_ID`. A client connected to a different `agentRegistryLogicId` can read agents but not write them (`INVALID_ARGUMENT`).
