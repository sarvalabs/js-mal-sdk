# Errors

Verified against js-mal-sdk 0.1.0-rc2, in `src/constants.ts`, `src/errors.ts`.

Every failure is a `MalError` with `code` (an `ErrorCode`), `message`, and `details` (e.g. `path` for a bad field, `hash` for a sent interaction). `authorize` returns its refusals as `{ ok: false, code, reason }` instead of throwing.

```ts
try {
    await mal.delegations.create(input);
} catch (error) {
    if (isMalError(error, ErrorCode.SCOPE_ESCALATION)) showFieldError(error.details.path, error.message);
    else throw error;
}
```

| Stage | Code | Meaning |
|---|---|---|
| Input | `INVALID_SHAPE` | A field is malformed or out of bounds; `details.path` names it. Also a scope outside `manifest` |
| | `INVALID_ARGUMENT` | Malformed id, account, DID or page request; both or neither of `agentId`/`grantees`; an incompatible logic |
| Delegating | `UNKNOWN_PARENT` · `PARENT_REVOKED` · `PARENT_EXPIRED` | The parent chain can't be used |
| | `NOT_HOLDER` | The signer doesn't hold the parent (also an `authorize` refusal) |
| | `DEPTH_VIOLATION` | Deeper than the grant's `maxDelegationDepth` |
| | `DELEGATION_NOT_PERMITTED` | The parent delegation has `canDelegate: false` |
| | `SCOPE_ESCALATION` | Wider than the parent, or expires later |
| Revoking | `NOT_AUTHORIZED_TO_REVOKE` | Only the issuer revokes |
| | `ALREADY_REVOKED` | Revocation is final |
| | `GRANT_EXPIRED` · `DELEGATION_EXPIRED` | Already over; refused before sending |
| Resolving | `UNKNOWN_GRANT` · `UNKNOWN_DELEGATION` | Nothing stored under the id |
| | `GRANT_REVOKED` · `DELEGATION_REVOKED` | A link was revoked |
| | `GRANT_EXPIRED` · `DELEGATION_EXPIRED` | A link expired |
| | `BROKEN_CHAIN` | A link was written around the SDK and grants nothing |
| Authorizing | `CONTEXT_MISMATCH` | The authority is for another service |
| | `OUT_OF_SCOPE` | Action not granted, or a value missing or outside its limit; see `breaches` |
| | `AGENT_NOT_REGISTERED` | No agent given when required, not registered, or its wallet isn't the caller |
| | `AGENT_NOT_ACTIVE` | Paused or retired |
| Agents | `NOT_OWNER` | Only the owner changes an agent |
| | `AGENT_DEPRECATED` | Retired, which is final |
| | `AGENT_LIMIT` | The owner, or a transfer's new owner, already has 500 agents |
| | `UPLOADER_REQUIRED` · `UPLOAD_FAILED` | Building a card needs a working `cardUploader` |
| Sending | `READ_ONLY_CLIENT` · `INSUFFICIENT_FUNDS` · `STATE_REVERTED` · `RECEIPT_TIMEOUT` · `NETWORK_ERROR` | See `writes.md` |
