// Reading records. A record's body never changes once written, so bodies are
// cached; its revocation is read fresh every time.

import { buildId, didOf, isGrantId, parseId, type RecordKind, toAccount } from "../core/ids.js";
import type { DelegationBody, GrantBody } from "../core/record-codec.js";
import type { RecordSource } from "../core/resolve.js";
import { ErrorCode, isMalError, MalError } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { AuthorityRegistryClient } from "../network/clients.js";
import type { Account, AuthorityId, Delegation, DelegationId, Grant, GrantId, Page, RecordStatus } from "../types.js";
import { type ListOptions, pageBounds } from "./paging.js";

const CACHE_LIMIT = 10_000;

type Body = GrantBody | DelegationBody;
type IdOf<K extends RecordKind> = K extends "grant" ? GrantId : DelegationId;
type RecordOf<K extends RecordKind> = K extends "grant" ? Grant : Delegation;

export class RecordStore {
    /** Bodies by id, including reads still in flight, so concurrent reads of one record share a request. */
    readonly #bodies = new Map<AuthorityId, Promise<Body | null>>();

    /** The records as a resolver source. */
    readonly source: RecordSource = { grant: (id) => this.grant(id), delegation: (id) => this.delegation(id) };

    constructor(
        private readonly registry: AuthorityRegistryClient,
        private readonly clockSkewSeconds: number,
        private readonly readConcurrency: number,
    ) {}

    /** Records that expire before this time are treated as expired. */
    cutoff(): number {
        return this.registry.now() + this.clockSkewSeconds;
    }

    async grant(id: GrantId): Promise<Grant | null> {
        const [body, revokedAt] = await Promise.all([this.#body(id, () => this.registry.grantBody(id)), this.registry.revokedAt(id)]);
        if (!body) return null;
        return {
            grantId: id,
            grantorDid: didOf(parseId(id).owner),
            ...(body as GrantBody),
            revokedAt,
            status: this.#status(body, revokedAt),
        };
    }

    async delegation(id: DelegationId): Promise<Delegation | null> {
        const [body, revokedAt] = await Promise.all([this.#body(id, () => this.registry.delegationBody(id)), this.registry.revokedAt(id)]);
        if (!body) return null;
        return {
            delegationId: id,
            delegatorDid: didOf(parseId(id).owner),
            ...(body as DelegationBody),
            revokedAt,
            status: this.#status(body, revokedAt),
        };
    }

    /** The grant or delegation under `id`, or null when nothing is stored there. */
    record(id: AuthorityId): Promise<Grant | Delegation | null> {
        return isGrantId(id) ? this.grant(id) : this.delegation(id);
    }

    /**
     * A page of the records of `kind` an account issued, oldest first. Ids are
     * numbered from 1 in the issuer's account, so a page is generated from the
     * count. With `withRecords`, records the SDK can't decode are left out.
     */
    async list<K extends RecordKind>(kind: K, account: string, options: ListOptions): Promise<Page<IdOf<K>> | Page<RecordOf<K>>> {
        const owner = toAccount(account);
        const { offset, limit } = pageBounds(options, LIMITS.maxPageSize);
        const total = await this.registry.count(kind, owner);
        const ids = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => buildId(kind, owner, offset + i + 1));
        if (!options.withRecords) return { items: ids, total };
        const records = await this.#map(ids, (id) =>
            this.record(id).catch((error: unknown) => {
                if (isMalError(error, ErrorCode.BROKEN_CHAIN)) return null;
                throw error;
            }),
        );
        return { items: records.filter((record) => record !== null) as RecordOf<K>[], total };
    }

    /**
     * Refuses to revoke the sender's own record once it has expired: it is
     * already over, and revoking it would only lock collateral.
     */
    async checkRevocable(id: AuthorityId, sender: Account): Promise<void> {
        if (parseId(id).owner !== sender) return;
        const record = await this.record(id);
        if (record && record.revokedAt === null && record.expiresAt <= this.registry.now()) {
            throw new MalError(isGrantId(id) ? ErrorCode.GRANT_EXPIRED : ErrorCode.DELEGATION_EXPIRED, `${id} has expired`);
        }
    }

    /** Runs `task` on every item, `readConcurrency` at a time, keeping order. */
    async #map<T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> {
        const results = new Array<R>(items.length);
        let next = 0;
        const worker = async () => {
            while (next < items.length) {
                const i = next++;
                results[i] = await task(items[i]);
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.readConcurrency, items.length) }, worker));
        return results;
    }

    #body(id: AuthorityId, load: () => Promise<Body | null>): Promise<Body | null> {
        const cached = this.#bodies.get(id);
        if (cached) return cached;
        const body = load().then((loaded) => {
            // Only a stored body is kept: a missing record may still be written under its id.
            if (!loaded) this.#bodies.delete(id);
            return loaded;
        });
        body.catch(() => this.#bodies.delete(id));
        if (this.#bodies.size >= CACHE_LIMIT) {
            const oldest = this.#bodies.keys().next();
            if (!oldest.done) this.#bodies.delete(oldest.value);
        }
        this.#bodies.set(id, body);
        return body;
    }

    #status(body: Body, revokedAt: number | null): RecordStatus {
        if (revokedAt !== null) return "revoked";
        return this.cutoff() >= body.expiresAt ? "expired" : "active";
    }
}
