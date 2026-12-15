# Events

Every registry write emits an event to the account that made it. Events are a history: to decide whether something may be done now, use [`authorize`](verification.md#authorize).

| Method | |
|---|---|
| [`events.list`](#eventslist) | Read an account's events |
| [`events.watch`](#eventswatch) | Follow an account's new events |

| Event | Fields |
|---|---|
| `GrantCreated` | `grantId`, `grantorDid`, `context` |
| `GrantRevoked` | `grantId` |
| `DelegationCreated` | `delegationId`, `grantId`, `delegatorDid`, `delegateeDid` |
| `DelegationRevoked` | `delegationId` |

Each event also carries `account`, `height` (that account's height) and `ixHash` (the interaction that recorded it). Events from interactions that reverted are never reported.

## `events.list`

Reads an account's events, oldest first.

```ts
mal.events.list(options: EventListOptions): AsyncGenerator<RecordedEvent>
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `options.account` | `string` | The account whose writes to read |
| `options.fromHeight` | `number` | Default `0` |
| `options.toHeight` | `number` | Default: the account's current height |
| `options.verified` | `boolean` | Drop events about records that were never valid. Set it for any feed people see. Default `false` |

**Errors** `INVALID_ARGUMENT` for a bad account or height, `NETWORK_ERROR`.

**Example**

```ts
for await (const event of verifier.events.list({ account: "0x9f3c…a1e4", verified: true })) {
    console.log(event);
}
```

```json
{
  "name": "GrantCreated",
  "grantId": "grt_9f3c…a1e4_1",
  "grantorDid": "did:moi:9f3c…a1e4",
  "context": "api.example.com",
  "account": "0x9f3c…a1e4",
  "height": 1,
  "ixHash": "0x8c41…d2f7"
}
```

## `events.watch`

Polls for an account's new events and calls `onEvent` once for each, in order. Returns a function that stops it.

```ts
mal.events.watch(options: EventWatchOptions, onEvent: (event: RecordedEvent) => void | Promise<void>): () => void
```

**Parameters**

| Name | Type | Description |
|---|---|---|
| `options.account` | `string` | The account to follow |
| `options.fromHeight` | `number` | Default: the account's next height |
| `options.verified` | `boolean` | As in `list` |
| `options.intervalMs` | `number` | Between polls. Default `5000` |
| `options.onError` | `(error: MalError) => void` | Gets each failure. The watch keeps going. Default: `console.error` |
| `onEvent` | `(event) => void \| Promise<void>` | Called for each event |

Delivery is **at least once**: after a failure, the watch retries from the height that failed. Make `onEvent` idempotent; `ixHash` and `name` identify an event.

**Example**

```ts
const stop = verifier.events.watch(
    { account: "0x9f3c…a1e4", verified: true, onError: (error) => log.warn(error) },
    async (event) => feed.upsert(event),
);

stop();
```
