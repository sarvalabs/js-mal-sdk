import { buildId, type RecordKind, toAccount } from "../core/ids.js";
import { ErrorCode, invalidArgument, isMalError } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { AuthorityRegistryClient } from "../network/clients.js";
import type { DelegationId, GrantId, Page, PageOptions } from "../types.js";
import type { RecordStore } from "./record-store.js";

export interface ListOptions extends PageOptions {
    /** Load each record too. Records the SDK can't decode are left out. */
    readonly withRecords?: boolean;
}

/** Checks a page request and returns its bounds. The default limit is 50, or `max` when lower. */
export const pageBounds = (options: PageOptions, max: number): { offset: number; limit: number } => {
    const { offset = 0, limit = Math.min(50, max) } = options;
    if (!Number.isSafeInteger(offset) || offset < 0) throw invalidArgument(`offset must be a non-negative integer, not ${offset}`);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) throw invalidArgument(`limit must be 1 to ${max}, not ${limit}`);
    return { offset, limit };
};

/**
 * A page of the records of `kind` an account issued, oldest first. Ids are
 * numbered from 1 in the issuer's account, so a page is generated from the
 * count; with `withRecords`, each record is loaded with `load`.
 */
export const listIssued = async <K extends RecordKind, R>(
    registry: AuthorityRegistryClient,
    store: RecordStore,
    kind: K,
    account: string,
    options: ListOptions,
    load: (id: K extends "grant" ? GrantId : DelegationId) => Promise<R | null>,
): Promise<Page<K extends "grant" ? GrantId : DelegationId> | Page<R>> => {
    const owner = toAccount(account);
    const { offset, limit } = pageBounds(options, LIMITS.maxPageSize);
    const total = await registry.count(kind, owner);
    const ids = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => buildId(kind, owner, offset + i + 1));
    if (!options.withRecords) return { items: ids, total };
    const records = await store.map(ids, (id) =>
        load(id).catch((error: unknown) => {
            if (isMalError(error, ErrorCode.BROKEN_CHAIN)) return null;
            throw error;
        }),
    );
    return { items: records.filter((record): record is Awaited<R> & {} => record !== null), total };
};
