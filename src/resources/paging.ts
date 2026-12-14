import { invalidArgument, nonNegativeInteger } from "../errors.js";
import type { PageOptions } from "../types.js";

export interface ListOptions extends PageOptions {
    /** Load each record too. Records the SDK can't decode are left out. */
    readonly withRecords?: boolean;
}

/** Checks a page request and returns its bounds. The default limit is 50, or `max` when lower. */
export const pageBounds = (options: PageOptions, max: number): { offset: number; limit: number } => {
    const { offset = 0, limit = Math.min(50, max) } = options;
    nonNegativeInteger(offset, "offset");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) throw invalidArgument(`limit must be 1 to ${max}, not ${limit}`);
    return { offset, limit };
};
