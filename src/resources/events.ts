import { toAccount } from "../core/ids.js";
import { invalidArgument, type MalError, networkError } from "../errors.js";
import type { AuthorityRegistryClient } from "../network/clients.js";
import type { Account, AuthorityId, RecordedEvent } from "../types.js";

export interface EventListOptions {
    /** The account whose writes to read. */
    readonly account: string;
    /** Default 0. */
    readonly fromHeight?: number;
    /** Default: the account's current height. */
    readonly toHeight?: number;
    /**
     * Drop events about records that were never valid. Anyone can write a
     * record around the SDK, so set this for any feed shown to people.
     */
    readonly verified?: boolean;
}

export interface EventWatchOptions {
    readonly account: string;
    /** Default: the account's next height. */
    readonly fromHeight?: number;
    readonly verified?: boolean;
    /** Milliseconds between polls. Default 5,000. */
    readonly intervalMs?: number;
    /** Gets each failure; the watch keeps going and retries. Default: `console.error`. */
    readonly onError?: (error: MalError) => void;
}

const checkHeight = (value: number | undefined, name: string): void => {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw invalidArgument(`${name} must be a non-negative integer`);
};

const subject = (event: RecordedEvent): AuthorityId => ("delegationId" in event ? event.delegationId : event.grantId);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The registry's events, read from the history of the account that wrote them. */
export class EventsResource {
    constructor(
        private readonly registry: AuthorityRegistryClient,
        private readonly isAuthentic: (id: AuthorityId) => Promise<boolean>,
    ) {}

    /** The account's MAL events, oldest first. */
    async *list(options: EventListOptions): AsyncGenerator<RecordedEvent> {
        const account = toAccount(options.account);
        checkHeight(options.fromHeight, "fromHeight");
        checkHeight(options.toHeight, "toHeight");
        const toHeight = options.toHeight ?? (await this.registry.height(account));
        if (toHeight === null) return;
        for (const event of await this.registry.events(account, options.fromHeight ?? 0, toHeight)) {
            if (!options.verified || (await this.isAuthentic(subject(event)))) yield event;
        }
    }

    /**
     * Calls `onEvent` for each new event, in order. Delivery is at least once,
     * so `onEvent` must be idempotent: after a failure, the watch retries from
     * the height that failed. Returns a function that stops it.
     */
    watch(options: EventWatchOptions, onEvent: (event: RecordedEvent) => void | Promise<void>): () => void {
        const account: Account = toAccount(options.account);
        checkHeight(options.fromHeight, "fromHeight");
        const intervalMs = options.intervalMs ?? 5_000;
        const onError = options.onError ?? ((error: MalError) => console.error("js-mal-sdk events.watch:", error));
        let stopped = false;
        let next = options.fromHeight;

        void (async () => {
            while (!stopped) {
                try {
                    const height = await this.registry.height(account);
                    next ??= height === null ? 0 : height + 1;
                    if (height !== null && height >= next) {
                        for await (const event of this.list({
                            account,
                            fromHeight: next,
                            toHeight: height,
                            verified: options.verified ?? false,
                        })) {
                            if (stopped) return;
                            next = event.height;
                            await onEvent(event);
                        }
                        next = height + 1;
                    }
                } catch (error) {
                    try {
                        onError(networkError(error, { stage: "events.watch", height: next }));
                    } catch {
                        // A failing onError must not end the watch.
                    }
                }
                if (!stopped) await sleep(intervalMs);
            }
        })();

        return () => {
            stopped = true;
        };
    }
}
