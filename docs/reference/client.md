# Client

Create a client, or deploy a registry of your own.

| Method | |
|---|---|
| [`Mal.connect`](#malconnect) | Create a client |
| [`Mal.deploy`](#maldeploy) | Deploy an AuthorityRegistry of your own |
| [`mal.did`](#maldid) | The signer's DID |

## `Mal.connect`

Opens the authority registry and the agent registry, and returns a client.

```ts
Mal.connect(signerOrProvider: Signer | AbstractProvider, options?: ConnectOptions): Promise<Mal>
```

Pass a `Signer` to read and write, or a provider to read only. A verifier needs no key.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `signerOrProvider` | `Signer \| AbstractProvider` | A js-moi-sdk signer connected to a provider, or a provider |
| `options.authorityRegistryLogicId` | `string` | The AuthorityRegistry logic. Default: `MOI_AUTHORITY_REGISTRY_LOGIC_ID`, or devnet's |
| `options.agentRegistryLogicId` | `string` | The agent registry. Default: `MOI_AGENT_REGISTRY_LOGIC_ID`, or devnet's |
| `options.cardUploader` | `(cardJson: string) => Promise<string>` | Stores an agent card and returns its URI. Needed to build cards |
| `options.clockSkewSeconds` | `number` | Records this close to expiring count as expired. Default `30` |
| `options.readConcurrency` | `number` | Parallel reads when listing. Default `8` |
| `options.fuelPrice` | `number` | Fuel price for every write. Default `50` |

**Returns** `Mal`, with [`agents`](agents.md), [`grants`](grants.md), [`delegations`](delegations.md), [`events`](events.md) and the [verification](verification.md) methods.

**Errors**

| Code | When |
|---|---|
| `INVALID_ARGUMENT` | The signer has no provider, or the logic isn't a compatible AuthorityRegistry |
| `NETWORK_ERROR` | The node can't be reached |

**Example**

```ts
import { VoyageProvider, Wallet } from "js-moi-sdk";
import { Mal } from "js-mal-sdk";

const provider = new VoyageProvider("devnet");
const wallet = await Wallet.fromMnemonic(process.env.MNEMONIC!);
wallet.connect(provider);

const mal = await Mal.connect(wallet);        // reads and writes
const verifier = await Mal.connect(provider); // reads only
```

## `Mal.deploy`

Deploys a new AuthorityRegistry, for a private network or an isolated test. On devnet, `Mal.connect` uses the shared registry.

```ts
Mal.deploy(signer: Signer, options?: DeployOptions): Promise<{ logicId: Account; hash: string }>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `signer` | `Signer` | Pays for the deploy |
| `options.fuelPrice` | `number` | Default `50` |
| `options.storageFund` | `bigint` | KMOI in anu, sent to the new logic to back its own storage. Default 25 KMOI |

**Returns**

| Field | Type | Description |
|---|---|---|
| `logicId` | `Account` | The new registry. Pass it to `Mal.connect` as `authorityRegistryLogicId` |
| `hash` | `string` | The deploy interaction |

**Errors** `STATE_REVERTED` when `storageFund` is too small to back the logic (12 KMOI is, on devnet), and the [sending errors](errors.md#sending).

**Example**

```ts
const { logicId } = await Mal.deploy(wallet);
```

```json
{ "logicId": "0x2000…0000", "hash": "0x8c41…d2f7" }
```

## `mal.did`

The signer's DID.

```ts
mal.did(): DID
```

**Errors** `READ_ONLY_CLIENT` on a client without a signer.

**Example**

```ts
mal.did();
```

```json
"did:moi:9f3c…a1e4"
```
