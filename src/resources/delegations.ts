import { didOf, isDelegationId, parseId, toAuthorityId, toDelegationId, toDid } from "../core/ids.js";
import { resolveAuthority } from "../core/resolve.js";
import { findEscalation } from "../core/scope.js";
import { validateDelegation } from "../core/validate.js";
import { ErrorCode, isMalError, MalError } from "../errors.js";
import type { AuthorityRegistryClient, RegistryWrite } from "../network/clients.js";
import type {
    Account,
    AuthorityId,
    CreateDelegationInput,
    Delegation,
    DelegationId,
    Page,
    ResolvedAuthority,
    WriteResult,
} from "../types.js";
import { type ListOptions, listIssued } from "./paging.js";
import type { RecordStore } from "./record-store.js";
import { type WriteMethod, writeMethod } from "./write-method.js";

/** How a dead or missing parent chain is reported to someone delegating from it. */
const PARENT_FAILURES: Readonly<Partial<Record<ErrorCode, ErrorCode>>> = {
    [ErrorCode.UNKNOWN_GRANT]: ErrorCode.UNKNOWN_PARENT,
    [ErrorCode.UNKNOWN_DELEGATION]: ErrorCode.UNKNOWN_PARENT,
    [ErrorCode.BROKEN_CHAIN]: ErrorCode.UNKNOWN_PARENT,
    [ErrorCode.GRANT_REVOKED]: ErrorCode.PARENT_REVOKED,
    [ErrorCode.DELEGATION_REVOKED]: ErrorCode.PARENT_REVOKED,
    [ErrorCode.GRANT_EXPIRED]: ErrorCode.PARENT_EXPIRED,
    [ErrorCode.DELEGATION_EXPIRED]: ErrorCode.PARENT_EXPIRED,
};

/** Delegations: a narrower slice of a grant, passed down one link at a time. */
export class DelegationsResource {
    /**
     * Hands a narrower slice of what the signer holds to one DID. The whole
     * chain above it is resolved first, and the write is refused before it is
     * sent unless it would resolve: UNKNOWN_PARENT, PARENT_REVOKED,
     * PARENT_EXPIRED, NOT_HOLDER, DEPTH_VIOLATION, DELEGATION_NOT_PERMITTED or
     * SCOPE_ESCALATION. The signer's account pays the storage collateral.
     */
    readonly create: WriteMethod<CreateDelegationInput, WriteResult & { readonly delegationId: DelegationId }>;
    /**
     * Ends the delegation and everything below it; final. Only its delegator
     * can. Fails with UNKNOWN_DELEGATION, NOT_AUTHORIZED_TO_REVOKE,
     * ALREADY_REVOKED or DELEGATION_EXPIRED.
     */
    readonly revoke: WriteMethod<string, WriteResult>;

    constructor(
        private readonly registry: AuthorityRegistryClient,
        private readonly store: RecordStore,
    ) {
        this.create = writeMethod(
            registry,
            (input, sender) => this.#prepareCreate(input, sender),
            ({ hash, fuelUsed, id }) => ({
                delegationId: id as DelegationId,
                hash,
                fuelUsed,
            }),
        );
        this.revoke = writeMethod(
            registry,
            (delegationId, sender) => this.#prepareRevoke(toDelegationId(delegationId), sender),
            ({ hash, fuelUsed }) => ({
                hash,
                fuelUsed,
            }),
        );
    }

    /** The delegation, or null when nothing is stored under the id. */
    get(delegationId: string): Promise<Delegation | null> {
        return this.store.delegation(toDelegationId(delegationId));
    }

    /** The delegations an account issued, oldest first. */
    list(account: string, options?: ListOptions & { readonly withRecords?: false }): Promise<Page<DelegationId>>;
    list(account: string, options: ListOptions & { readonly withRecords: true }): Promise<Page<Delegation>>;
    list(account: string, options: ListOptions = {}): Promise<Page<DelegationId> | Page<Delegation>> {
        return listIssued(this.registry, this.store, "delegation", account, options, (id) => this.store.delegation(id));
    }

    async #prepareCreate(input: CreateDelegationInput, sender: Account): Promise<RegistryWrite> {
        validateDelegation(input, undefined, this.registry.now());
        const parentId = toAuthorityId(input.parentId);
        const parent = await this.#resolveParent(parentId);
        if (!parent.actorBinding.includes(didOf(sender))) {
            throw new MalError(ErrorCode.NOT_HOLDER, `${didOf(sender)} does not hold ${parentId}`);
        }
        const depth = parent.chain.length;
        if (depth > parent.maxDelegationDepth) {
            throw new MalError(ErrorCode.DEPTH_VIOLATION, `${parent.grantId} allows delegation ${parent.maxDelegationDepth} deep`);
        }
        if (isDelegationId(parentId) && (await this.store.delegation(parentId))?.canDelegate !== true) {
            throw new MalError(ErrorCode.DELEGATION_NOT_PERMITTED, `${parentId} cannot be delegated further`);
        }
        const escalation = findEscalation(input.scope, input.expiresAt, parent.scope, parent.expiresAt);
        if (escalation) throw new MalError(ErrorCode.SCOPE_ESCALATION, `${escalation.path} ${escalation.reason}`, { ...escalation });
        return {
            endpoint: "CreateDelegation",
            body: {
                grantId: parent.grantId,
                parentId,
                depth,
                delegateeDid: toDid(input.delegateeDid),
                scope: input.scope,
                canDelegate: input.canDelegate ?? false,
                expiresAt: input.expiresAt,
            },
        };
    }

    /** An expired delegation is already over: revoking it would only lock collateral, so it is refused here. */
    async #prepareRevoke(delegationId: DelegationId, sender: Account): Promise<RegistryWrite> {
        if (parseId(delegationId).owner === sender) {
            const delegation = await this.store.delegation(delegationId);
            if (delegation && delegation.revokedAt === null && delegation.expiresAt <= this.registry.now()) {
                throw new MalError(ErrorCode.DELEGATION_EXPIRED, `${delegationId} has expired`);
            }
        }
        return { endpoint: "RevokeDelegation", id: delegationId };
    }

    async #resolveParent(parentId: AuthorityId): Promise<ResolvedAuthority> {
        try {
            return await resolveAuthority(parentId, this.store.cutoff(), this.store.source);
        } catch (error) {
            const code = isMalError(error) ? PARENT_FAILURES[error.code] : undefined;
            if (!code) throw error;
            throw new MalError(code, `parent ${parentId}: ${(error as MalError).message}`, { cause: (error as MalError).code });
        }
    }
}
