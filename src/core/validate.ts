// The checks a write must pass before it is sent. They need no network, so a
// consent screen can run them as the user edits.

import { ErrorCode, invalidArgument, invalidShape, MalError } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { CreateDelegationInput, CreateGrantInput, Delegation, Grant } from "../types.js";
import { toAgentId, toAuthorityId, toDid } from "./ids.js";
import { checkManifest, checkString, findEscalation, validateScope } from "./scope.js";

const nowInSeconds = (): number => Math.floor(Date.now() / 1000);

const checkExpiry = (expiresAt: unknown, now: number): void => {
    if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= now) {
        throw invalidShape("expiresAt", "must be a time in the future, in epoch seconds");
    }
};

/**
 * Throws a `MalError` unless `input` can be written as a grant: exactly one of
 * `grantees` and `agentId`, well-formed fields, a future expiry, and a scope
 * that fits `input.manifest` when one is given.
 */
export const validateGrant = (input: CreateGrantInput, now: number = nowInSeconds()): void => {
    if ((input.grantees === undefined) === (input.agentId === undefined)) {
        throw invalidArgument("give exactly one of grantees and agentId");
    }
    checkString(input.context, "context");
    if (input.grantees !== undefined) {
        const { grantees } = input;
        if (!Array.isArray(grantees) || grantees.length === 0 || grantees.length > LIMITS.maxGrantees) {
            throw invalidShape("grantees", `must hold 1 to ${LIMITS.maxGrantees} DIDs`);
        }
        const seen = new Set<string>();
        grantees.forEach((grantee, i) => {
            const did = toDid(grantee);
            if (seen.has(did)) throw invalidShape(`grantees[${i}]`, "is a duplicate");
            seen.add(did);
        });
    } else {
        toAgentId(input.agentId);
    }
    validateScope(input.scope);
    const depth = input.maxDelegationDepth;
    if (!Number.isSafeInteger(depth) || depth < 0 || depth > LIMITS.maxDelegationDepth) {
        throw invalidShape("maxDelegationDepth", `must be 0 to ${LIMITS.maxDelegationDepth}`);
    }
    checkExpiry(input.expiresAt, now);
    if (input.manifest) checkManifest(input.context, input.scope, input.manifest);
};

/**
 * Throws a `MalError` unless `input` can be written as a delegation. With
 * `parent`, it also checks that the parent can be delegated and that `input`
 * narrows it; the depth limit and the holder are checked against the whole
 * chain when the delegation is created.
 */
export const validateDelegation = (input: CreateDelegationInput, parent?: Grant | Delegation, now: number = nowInSeconds()): void => {
    toAuthorityId(input.parentId);
    toDid(input.delegateeDid);
    validateScope(input.scope);
    if (input.canDelegate !== undefined && typeof input.canDelegate !== "boolean") throw invalidShape("canDelegate", "must be a boolean");
    checkExpiry(input.expiresAt, now);
    if (parent) checkNarrows(input, parent);
};

/** Throws unless `parent` can be delegated and `input` asks for no more than it holds. */
export const checkNarrows = (input: Pick<CreateDelegationInput, "scope" | "expiresAt">, parent: Grant | Delegation): void => {
    if ("delegationId" in parent && !parent.canDelegate) {
        throw new MalError(ErrorCode.DELEGATION_NOT_PERMITTED, `${parent.delegationId} cannot be delegated further`);
    }
    const escalation = findEscalation(input.scope, input.expiresAt, parent.scope, parent.expiresAt);
    if (escalation) {
        throw new MalError(ErrorCode.SCOPE_ESCALATION, `${escalation.path} ${escalation.reason}`, { ...escalation });
    }
};
