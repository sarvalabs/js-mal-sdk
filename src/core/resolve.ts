// Resolution: proving what a grant or delegation allows at a given time.
//
// The registry stores what it is sent and checks only who wrote it, so nothing
// here trusts that the SDK's pre-write checks ran. Every link is re-proven
// from the stored records: well-formed, live, held by the right DID at the
// right depth, and no wider than its parent. A link that fails a structural
// check resolves as BROKEN_CHAIN and grants nothing.

import { ErrorCode, fail, MalError } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { AuthorityId, Delegation, DelegationId, Grant, GrantId, ResolvedAuthority } from "../types.js";
import { isDelegationId, isDid, isGrantId, toAuthorityId } from "./ids.js";
import { byteLength, findEscalation, validateScope } from "./scope.js";

/** Where the resolver reads records. Return null for a record that isn't stored. */
export interface RecordSource {
    grant(id: GrantId): Promise<Grant | null>;
    delegation(id: DelegationId): Promise<Delegation | null>;
}

/**
 * When the records must have been live: `at`, or, `asWritten`, the moment the
 * leaf was written. The order of writes within one second isn't recorded, so
 * as written, a revocation in that same second gets the benefit of the doubt.
 */
interface Moment {
    readonly at: number;
    readonly asWritten: boolean;
}

/** Whether `record` was revoked or had expired at the moment. */
const deadAt = (record: Grant | Delegation, { at, asWritten }: Moment): "revoked" | "expired" | null => {
    if (record.revokedAt !== null && (asWritten ? record.revokedAt < at : record.revokedAt <= at)) return "revoked";
    return at >= record.expiresAt ? "expired" : null;
};

/** The shape the SDK writes. A record without it was written around the SDK. */
const wellFormed = (record: Grant | Delegation): boolean => {
    try {
        validateScope(record.scope);
    } catch {
        return false;
    }
    if (record.createdAt >= record.expiresAt) return false;
    if ("delegationId" in record) {
        const { depth } = record;
        return (
            depth >= 1 &&
            depth <= LIMITS.maxDelegationDepth &&
            isGrantId(record.grantId) &&
            (depth === 1 ? record.parentId === record.grantId : isDelegationId(record.parentId)) &&
            isCanonicalDid(record.delegateeDid)
        );
    }
    const { grantees } = record;
    return (
        byteLength(record.context) >= 1 &&
        byteLength(record.context) <= LIMITS.maxStringBytes &&
        grantees.length >= 1 &&
        grantees.length <= LIMITS.maxGrantees &&
        new Set(grantees).size === grantees.length &&
        grantees.every(isCanonicalDid) &&
        record.maxDelegationDepth <= LIMITS.maxDelegationDepth
    );
};

const isCanonicalDid = (value: string): boolean => isDid(value) && value === value.toLowerCase();

const readGrant = async (source: RecordSource, id: GrantId, missing: ErrorCode): Promise<Grant> => {
    const grant = await source.grant(id);
    if (!grant) return fail(missing, `no grant ${id}`);
    if (!wellFormed(grant)) fail(ErrorCode.BROKEN_CHAIN, `${id} is malformed`);
    return grant;
};

const readDelegation = async (source: RecordSource, id: DelegationId, missing: ErrorCode): Promise<Delegation> => {
    const delegation = await source.delegation(id);
    if (!delegation) return fail(missing, `no delegation ${id}`);
    if (!wellFormed(delegation)) fail(ErrorCode.BROKEN_CHAIN, `${id} is malformed`);
    return delegation;
};

const requireLive = (record: Grant | Delegation, moment: Moment): void => {
    const dead = deadAt(record, moment);
    if (!dead) return;
    const id = "delegationId" in record ? record.delegationId : record.grantId;
    const kind = "delegationId" in record ? "DELEGATION" : "GRANT";
    fail(ErrorCode[`${kind}_${dead === "revoked" ? "REVOKED" : "EXPIRED"}`], `${id} is ${dead}`);
};

const broken = (id: AuthorityId, problem: string): never => fail(ErrorCode.BROKEN_CHAIN, `${id} ${problem}`);

/** Checks that `child` is a valid link under `parent`. */
const requireLink = (child: Delegation, parent: Grant | Delegation): void => {
    const id = child.delegationId;
    if (child.createdAt < parent.createdAt) broken(id, "predates its parent");
    if ("delegationId" in parent) {
        if (!parent.canDelegate) broken(id, "extends a delegation that cannot be delegated");
        if (parent.grantId !== child.grantId || parent.depth + 1 !== child.depth) broken(id, "is not linked to its parent");
        if (parent.delegateeDid !== child.delegatorDid) broken(id, "was not written by its parent's delegatee");
    } else if (!parent.grantees.includes(child.delegatorDid)) {
        broken(id, "was not written by a grantee");
    }
    if (findEscalation(child.scope, child.expiresAt, parent.scope, parent.expiresAt)) broken(id, "is wider than its parent");
};

/**
 * What `ref` allows at time `at` (epoch seconds). Throws a `MalError` with the
 * resolution code when it allows nothing: UNKNOWN_GRANT, UNKNOWN_DELEGATION,
 * GRANT_REVOKED, GRANT_EXPIRED, DELEGATION_REVOKED, DELEGATION_EXPIRED or
 * BROKEN_CHAIN. A malformed `ref` throws INVALID_ARGUMENT.
 */
export const resolveAuthority = (ref: string, at: number, source: RecordSource): Promise<ResolvedAuthority> =>
    walk(ref, source, () => ({ at, asWritten: false }));

/**
 * What `ref` allowed when it was written, whatever has happened to it since:
 * its own revocation and expiry don't count. Throws as `resolveAuthority`
 * does when it was never valid.
 */
export const resolveAsWritten = (ref: string, source: RecordSource): Promise<ResolvedAuthority> =>
    walk(ref, source, (leaf) => ({ at: leaf.createdAt, asWritten: true }));

const walk = async (ref: string, source: RecordSource, momentOf: (leaf: Grant | Delegation) => Moment): Promise<ResolvedAuthority> => {
    const id = toAuthorityId(ref);
    if (isGrantId(id)) {
        const grant = await readGrant(source, id, ErrorCode.UNKNOWN_GRANT);
        const moment = momentOf(grant);
        if (!moment.asWritten) requireLive(grant, moment);
        return {
            grantId: id,
            context: grant.context,
            grantorDid: grant.grantorDid,
            actorBinding: grant.grantees,
            scope: grant.scope,
            maxDelegationDepth: grant.maxDelegationDepth,
            expiresAt: grant.expiresAt,
            chain: [id],
        };
    }

    const leaf = await readDelegation(source, id as DelegationId, ErrorCode.UNKNOWN_DELEGATION);
    const moment = momentOf(leaf);
    if (!moment.asWritten) requireLive(leaf, moment);
    const chain: AuthorityId[] = [id];
    for (let current = leaf; ; ) {
        if (current.depth === 1) {
            const grant = await readGrant(source, current.grantId, ErrorCode.BROKEN_CHAIN);
            requireLive(grant, moment);
            requireLink(current, grant);
            if (leaf.depth > grant.maxDelegationDepth) broken(leaf.delegationId, "is deeper than its grant allows");
            chain.push(grant.grantId);
            return {
                grantId: grant.grantId,
                context: grant.context,
                grantorDid: grant.grantorDid,
                actorBinding: [leaf.delegateeDid],
                scope: leaf.scope,
                maxDelegationDepth: grant.maxDelegationDepth,
                expiresAt: leaf.expiresAt,
                chain,
            };
        }
        const parent = await readDelegation(source, current.parentId as DelegationId, ErrorCode.BROKEN_CHAIN);
        requireLive(parent, moment);
        requireLink(current, parent);
        chain.push(parent.delegationId);
        current = parent;
    }
};

/** Whether `error` is a resolution verdict (the authority isn't usable) rather than a failure to find out. */
export const isVerdict = (error: unknown): error is MalError => error instanceof MalError && RESOLUTION_CODES.has(error.code);

const RESOLUTION_CODES: ReadonlySet<ErrorCode> = new Set([
    ErrorCode.INVALID_ARGUMENT,
    ErrorCode.UNKNOWN_GRANT,
    ErrorCode.UNKNOWN_DELEGATION,
    ErrorCode.GRANT_REVOKED,
    ErrorCode.GRANT_EXPIRED,
    ErrorCode.DELEGATION_REVOKED,
    ErrorCode.DELEGATION_EXPIRED,
    ErrorCode.BROKEN_CHAIN,
]);
