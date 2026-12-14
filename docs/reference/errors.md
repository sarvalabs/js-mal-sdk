# Errors

Every failure is a `MalError` with a stable `code` from `ErrorCode`, a readable `message`, and `details`, such as `path` for a bad field or `hash` for a sent interaction. `isMalError(error, code?)` tells them apart:

```ts
import { ErrorCode, isMalError } from "js-mal-sdk";

try {
    await mal.delegations.create(input);
} catch (error) {
    if (isMalError(error, ErrorCode.SCOPE_ESCALATION)) showFieldError(error.details.path, error.message);
    else throw error;
}
```

[`authorize`](verification.md#authorize) doesn't throw refusals. It returns `{ ok: false, code, reason }`, with the same codes.

- [Input](#input) · [Delegating](#delegating) · [Revoking](#revoking) · [Resolving](#resolving) · [Authorizing](#authorizing) · [Agents](#agents) · [Sending](#sending)

## Input

| Code | Meaning |
|---|---|
| `INVALID_SHAPE` | A field is malformed or out of bounds; `details.path` names it. Also a scope outside the given `manifest` |
| `INVALID_ARGUMENT` | A malformed id, account, DID or page request; both or neither of `grantees` and `agentId`; a logic that isn't a compatible AuthorityRegistry |

## Delegating

Checked before a delegation is sent.

| Code | Meaning |
|---|---|
| `UNKNOWN_PARENT` | The parent, or a link above it, doesn't exist or is malformed |
| `PARENT_REVOKED` · `PARENT_EXPIRED` | A link above it was revoked, or has expired |
| `NOT_HOLDER` | The signer doesn't hold the parent |
| `DEPTH_VIOLATION` | Deeper than the grant's `maxDelegationDepth` |
| `DELEGATION_NOT_PERMITTED` | The parent delegation has `canDelegate: false` |
| `SCOPE_ESCALATION` | Wider than the parent, or expires later; `details.path` says where |

## Revoking

| Code | Meaning |
|---|---|
| `NOT_AUTHORIZED_TO_REVOKE` | Only a record's issuer can revoke it |
| `ALREADY_REVOKED` | Revocation is final |
| `GRANT_EXPIRED` · `DELEGATION_EXPIRED` | The record has expired, so it is already over. Refused before sending |

## Resolving

From `resolve` and `authorize`.

| Code | Meaning |
|---|---|
| `UNKNOWN_GRANT` · `UNKNOWN_DELEGATION` | Nothing is stored under the id |
| `GRANT_REVOKED` · `DELEGATION_REVOKED` | A link in the chain was revoked |
| `GRANT_EXPIRED` · `DELEGATION_EXPIRED` | A link in the chain has expired |
| `BROKEN_CHAIN` | A link is malformed, wasn't written by a holder, is wider than its parent, or is too deep. Such a chain was written around the SDK, and grants nothing |

## Authorizing

From `authorize`, and from grants to an `agentId`.

| Code | Meaning |
|---|---|
| `CONTEXT_MISMATCH` | The authority is for another service |
| `NOT_HOLDER` | `agentDid` doesn't hold the authority |
| `OUT_OF_SCOPE` | The action isn't granted, or a constraint value is missing or outside its limit. `breaches` lists each one |
| `AGENT_NOT_REGISTERED` | No agent was given when one is required, it isn't registered, or its wallet isn't the caller |
| `AGENT_NOT_ACTIVE` | The agent is paused or retired |

## Agents

| Code | Meaning |
|---|---|
| `NOT_OWNER` | Only the agent's owner can change it |
| `AGENT_DEPRECATED` | The agent is retired, which is final |
| `AGENT_LIMIT` | The owner, or the recipient of a transfer, already has 500 agents |
| `UPLOADER_REQUIRED` | A card must be built, and no `cardUploader` is set |
| `UPLOAD_FAILED` | The `cardUploader` threw |

## Sending

From any method that sends an interaction. `NETWORK_ERROR` also comes from reads.

| Code | Meaning | What to do |
|---|---|---|
| `READ_ONLY_CLIENT` | The client has no signer | Connect with a `Signer` |
| `INSUFFICIENT_FUNDS` | Not enough KMOI for fuel | Fund the sender, or use a fee payer |
| `STATE_REVERTED` | It ran, but the network discarded its writes, usually for lack of KMOI for storage | Fund the sender, then retry |
| `RECEIPT_TIMEOUT` | No receipt in time. It may still commit; `details.hash` has the interaction | Check with `get` or `list` before sending again |
| `NETWORK_ERROR` | The node was unreachable, or refused the interaction | Retry |
