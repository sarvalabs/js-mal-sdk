// Reading records. A record's body never changes once written, so bodies are
// cached; its revocation is read fresh every time.

import { didOf, parseId } from "../core/ids.js";
import type { DelegationBody, GrantBody } from "../core/record-codec.js";
import type { RecordSource } from "../core/resolve.js";
import type { AuthorityRegistryClient } from "../network/clients.js";
import type { AuthorityId, Delegation, DelegationId, Grant, GrantId, RecordStatus } from "../types.js";

const CACHE_LIMIT = 10_000;

export class RecordStore {
    readonly #bodies = new Map<AuthorityId, GrantBody | DelegationBody>();

    constructor(
        readonly registry: AuthorityRegistryClient,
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

    /** The records as a resolver source. */
    get source(): RecordSource {
        return { grant: (id) => this.grant(id), delegation: (id) => this.delegation(id) };
    }

    /** Runs `task` on every item, `readConcurrency` at a time, keeping order. */
    async map<T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> {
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

    async #body<B extends GrantBody | DelegationBody>(id: AuthorityId, load: () => Promise<B | null>): Promise<B | null> {
        const cached = this.#bodies.get(id) as B | undefined;
        if (cached) return cached;
        const body = await load();
        if (body) {
            if (this.#bodies.size >= CACHE_LIMIT) {
                const oldest = this.#bodies.keys().next();
                if (!oldest.done) this.#bodies.delete(oldest.value);
            }
            this.#bodies.set(id, body);
        }
        return body;
    }

    #status(body: GrantBody | DelegationBody, revokedAt: number | null): RecordStatus {
        if (revokedAt !== null) return "revoked";
        return this.cutoff() >= body.expiresAt ? "expired" : "active";
    }
}
