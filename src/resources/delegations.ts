import { didOf, toAuthorityId, toDelegationId, toDid } from "../core/ids.js";
import { type RecordSource, resolveAuthority } from "../core/resolve.js";
import { checkNarrows, validateDelegation } from "../core/validate.js";
import { ErrorCode, isMalError, MalError } from "../errors.js";
import type { AuthorityRegistryClient, RegistryWrite } from "../network/clients.js";
import type {
    Account,
    AuthorityId,
    CreateDelegationInput,
    Delegation,
    DelegationId,
    Grant,
    Page,
    ResolvedAuthority,
    WriteResult,
} from "../types.js";
import type { ListOptions } from "./paging.js";
import type { RecordStore } from "./record-store.js";
import { toWriteResult, type WriteMethod, writeMethod } from "./write-method.js";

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
            (written) => ({ ...toWriteResult(written), delegationId: written.id as DelegationId }),
        );
        this.revoke = writeMethod(
            registry,
            async (delegationId, sender) => {
                const id = toDelegationId(delegationId);
                await store.checkRevocable(id, sender);
                return { endpoint: "RevokeDelegation", id };
            },
            toWriteResult,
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
        return this.store.list("delegation", account, options);
    }

    async #prepareCreate(input: CreateDelegationInput, sender: Account): Promise<RegistryWrite> {
        validateDelegation(input, undefined, this.registry.now());
        const parentId = toAuthorityId(input.parentId);
        const { authority: parent, record } = await this.#resolveParent(parentId);
        if (!parent.actorBinding.includes(didOf(sender))) {
            throw new MalError(ErrorCode.NOT_HOLDER, `${didOf(sender)} does not hold ${parentId}`);
        }
        const depth = parent.chain.length;
        if (depth > parent.maxDelegationDepth) {
            throw new MalError(ErrorCode.DEPTH_VIOLATION, `${parent.grantId} allows delegation ${parent.maxDelegationDepth} deep`);
        }
        checkNarrows(input, record);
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

    /** The parent's authority and its own record, read once: the walk up the chain reads it first. */
    async #resolveParent(parentId: AuthorityId): Promise<{ authority: ResolvedAuthority; record: Grant | Delegation }> {
        const read: { record?: Grant | Delegation | null } = {};
        const keep = <R extends Grant | Delegation>(id: AuthorityId, record: R | null): R | null => {
            if (id === parentId) read.record = record;
            return record;
        };
        const source: RecordSource = {
            grant: async (id) => keep(id, await this.store.grant(id)),
            delegation: async (id) => keep(id, await this.store.delegation(id)),
        };
        try {
            const authority = await resolveAuthority(parentId, this.store.cutoff(), source);
            if (!read.record) throw new MalError(ErrorCode.UNKNOWN_PARENT, `parent ${parentId} is not stored`);
            return { authority, record: read.record };
        } catch (error) {
            const code = isMalError(error) ? PARENT_FAILURES[error.code] : undefined;
            if (!code) throw error;
            throw new MalError(code, `parent ${parentId}: ${(error as MalError).message}`, { cause: (error as MalError).code });
        }
    }
}
