// Everything about a scope: its shape, whether one narrows another, whether a
// request falls inside it, and whether it fits a service's manifest.

import { invalidShape } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { AuthorityManifest, Breach, ConstraintValue, ScopeEntry } from "../types.js";

const encoder = new TextEncoder();
const KINDS: ReadonlySet<string> = new Set(["string", "number", "boolean", "strings", "numbers", "ref"]);

export const byteLength = (text: string): number => encoder.encode(text).length;

const isU64 = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A non-empty string of at most `maxStringBytes` UTF-8 bytes. */
export const checkString = (value: unknown, path: string): void => {
    if (typeof value !== "string" || value.length === 0 || byteLength(value) > LIMITS.maxStringBytes) {
        throw invalidShape(path, `must be 1 to ${LIMITS.maxStringBytes} bytes`);
    }
};

const checkList = (value: unknown, path: string, min: number, max: number, noun: string): unknown[] => {
    if (!Array.isArray(value) || value.length < min || value.length > max) throw invalidShape(path, `must hold ${min} to ${max} ${noun}`);
    return value;
};

const checkConstraint = (value: ConstraintValue, path: string): void => {
    if (typeof value !== "object" || value === null || !KINDS.has(value.kind)) throw invalidShape(path, "has an unknown kind");
    switch (value.kind) {
        case "string":
        case "ref":
            checkString(value.value, `${path}.value`);
            return;
        case "number":
            if (!isU64(value.value)) throw invalidShape(`${path}.value`, "must be a non-negative safe integer");
            return;
        case "boolean":
            if (typeof value.value !== "boolean") throw invalidShape(`${path}.value`, "must be a boolean");
            return;
        case "strings":
            checkList(value.value, `${path}.value`, 0, LIMITS.maxListValues, "values").forEach((item, i) => {
                checkString(item, `${path}.value[${i}]`);
            });
            return;
        case "numbers":
            checkList(value.value, `${path}.value`, 0, LIMITS.maxListValues, "values").forEach((item, i) => {
                if (!isU64(item)) throw invalidShape(`${path}.value[${i}]`, "must be a non-negative safe integer");
            });
    }
};

/** Bytes a stored scope takes to read: every string, plus 8 per number. */
const scopeBytes = (scope: readonly ScopeEntry[]): number => {
    let total = 0;
    for (const entry of scope) {
        total += byteLength(entry.resource);
        for (const action of entry.actions) total += byteLength(action);
        for (const [key, constraint] of Object.entries(entry.constraints)) {
            total += byteLength(key);
            switch (constraint.kind) {
                case "string":
                case "ref":
                    total += byteLength(constraint.value);
                    break;
                case "strings":
                    for (const item of constraint.value) total += byteLength(item);
                    break;
                case "numbers":
                    total += 8 * constraint.value.length;
                    break;
                default:
                    total += 8;
            }
        }
    }
    return total;
};

/** Throws `INVALID_SHAPE`, naming the field in `details.path`, unless `scope` is well-formed. */
export const validateScope = (scope: readonly ScopeEntry[], path = "scope"): void => {
    checkList(scope, path, 1, LIMITS.maxScopeEntries, "entries");
    const seen = new Set<string>();
    scope.forEach((entry, i) => {
        const at = `${path}[${i}]`;
        if (typeof entry !== "object" || entry === null) throw invalidShape(at, "must be an object");
        checkString(entry.resource, `${at}.resource`);
        checkList(entry.actions, `${at}.actions`, 1, LIMITS.maxActionsPerEntry, "actions").forEach((action, j) => {
            checkString(action, `${at}.actions[${j}]`);
            const pair = JSON.stringify([entry.resource, action]);
            if (seen.has(pair)) throw invalidShape(`${at}.actions[${j}]`, `repeats (${entry.resource}, ${action})`);
            seen.add(pair);
        });
        if (typeof entry.constraints !== "object" || entry.constraints === null || Array.isArray(entry.constraints)) {
            throw invalidShape(`${at}.constraints`, "must be an object");
        }
        const keys = Object.keys(entry.constraints);
        if (keys.length > LIMITS.maxConstraintsPerEntry) {
            throw invalidShape(`${at}.constraints`, `must hold at most ${LIMITS.maxConstraintsPerEntry}`);
        }
        for (const key of keys) {
            checkString(key, `${at}.constraints key`);
            checkConstraint(entry.constraints[key], `${at}.constraints.${key}`);
        }
    });
    if (scopeBytes(scope) > LIMITS.maxScopeBytes) throw invalidShape(path, `must be at most ${LIMITS.maxScopeBytes} bytes`);
};

// --- Narrowing ---------------------------------------------------------------------

/** Numbers are ceilings, lists narrow to subsets, and the rest (a `ref` included) stay equal. */
const constraintWithin = (child: ConstraintValue, parent: ConstraintValue): boolean => {
    if (child.kind !== parent.kind) return false;
    switch (child.kind) {
        case "number":
            return child.value <= (parent.value as number);
        case "strings":
            return child.value.every((item) => (parent.value as readonly string[]).includes(item));
        case "numbers":
            return child.value.every((item) => (parent.value as readonly number[]).includes(item));
        default:
            return child.value === parent.value;
    }
};

/** Why `child` isn't inside `parent`, or null when it is. A child keeps every parent key and may add its own. */
const entryEscalation = (child: ScopeEntry, parent: ScopeEntry): string | null => {
    if (child.resource !== parent.resource) return "resource";
    const extra = child.actions.find((action) => !parent.actions.includes(action));
    if (extra !== undefined) return `action ${extra}`;
    for (const [key, ceiling] of Object.entries(parent.constraints)) {
        const value = child.constraints[key];
        if (!value) return `constraint ${key} is dropped`;
        if (!constraintWithin(value, ceiling)) return `constraint ${key} is wider`;
    }
    return null;
};

interface Escalation {
    /** `expiresAt`, or the child scope entry at fault, e.g. `scope[1]`. */
    readonly path: string;
    readonly reason: string;
}

/**
 * Where a child is wider than its parent, or null when it narrows it: every
 * child entry must sit inside one parent entry, and it must expire no later.
 */
export const findEscalation = (
    child: readonly ScopeEntry[],
    childExpiresAt: number,
    parent: readonly ScopeEntry[],
    parentExpiresAt: number,
): Escalation | null => {
    if (childExpiresAt > parentExpiresAt) return { path: "expiresAt", reason: "is later than the parent's" };
    for (const [i, entry] of child.entries()) {
        if (parent.some((candidate) => entryEscalation(entry, candidate) === null)) continue;
        const sameResource = parent.find((candidate) => candidate.resource === entry.resource);
        const reason = sameResource ? entryEscalation(entry, sameResource) : null;
        return { path: `scope[${i}]`, reason: reason ?? `resource ${entry.resource} is not in the parent` };
    }
    return null;
};

// --- Matching a request --------------------------------------------------------------

const describe = (value: unknown): string => (typeof value === "string" ? JSON.stringify(value) : String(value));

const isAmount = (value: unknown): value is number | bigint =>
    (typeof value === "number" && Number.isFinite(value)) || typeof value === "bigint";

/**
 * Why `value` breaks `constraint`, or null when it satisfies it. A `ref` takes
 * no value: it passes here when it has a resolver, which decides it later.
 */
const breach = (key: string, constraint: ConstraintValue, value: unknown, resolvable: boolean): string | null => {
    if (constraint.kind === "ref") return resolvable ? null : `${key} has no resolver`;
    if (value === undefined) return `${key} is missing`;
    switch (constraint.kind) {
        case "number":
            if (!isAmount(value)) return `${key} must be a number`;
            // Number and bigint compare exactly in JS.
            return value <= constraint.value ? null : `${key} ${describe(value)} > ${constraint.value}`;
        case "strings":
        case "numbers": {
            const items = Array.isArray(value) ? value : [value];
            if (items.length === 0) return `${key} has no values`;
            const outside = items.find((item) => !(constraint.value as readonly unknown[]).includes(item));
            return outside === undefined ? null : `${key} ${describe(outside)} is not allowed`;
        }
        default:
            return value === constraint.value ? null : `${key} must be ${describe(constraint.value)}`;
    }
};

const entryFor = (scope: readonly ScopeEntry[], resource: string, action: string): ScopeEntry | undefined =>
    scope.find((candidate) => candidate.resource === resource && candidate.actions.includes(action));

/** Breaches as one refusal, or null when there are none. */
export const asRefusal = (breaches: readonly Breach[]): { readonly reason: string; readonly breaches: readonly Breach[] } | null =>
    breaches.length ? { reason: breaches.map((b) => b.reason).join("; "), breaches } : null;

/**
 * Why a request falls outside `scope`, or null when it is inside: the entry
 * for its resource and action must exist, and every one of that entry's
 * constraints needs a value that satisfies it, or for a `ref`, a resolver in
 * `resolvable`. Values with no constraint are ignored. Reports every
 * constraint broken, in key order (as MOI stores them), so a service can
 * explain the refusal in the terms that matter to it.
 */
export const findBreaches = (
    scope: readonly ScopeEntry[],
    resource: string,
    action: string,
    values: Readonly<Record<string, unknown>> = {},
    resolvable: (key: string) => boolean = () => false,
): { readonly reason: string; readonly breaches: readonly Breach[] } | null => {
    const entry = entryFor(scope, resource, action);
    if (!entry) return { reason: `${action} on ${resource} is not granted`, breaches: [] };
    const breaches = Object.keys(entry.constraints)
        .sort()
        .flatMap((constraint) => {
            const value = Object.hasOwn(values, constraint) ? values[constraint] : undefined;
            const reason = breach(constraint, entry.constraints[constraint], value, resolvable(constraint));
            return reason ? [{ constraint, reason }] : [];
        });
    return asRefusal(breaches);
};

/** The `ref` constraints of the entry a request falls in, in key order. */
export const refsFor = (
    scope: readonly ScopeEntry[],
    resource: string,
    action: string,
): readonly { readonly constraint: string; readonly value: string }[] => {
    const constraints = entryFor(scope, resource, action)?.constraints ?? {};
    return Object.keys(constraints)
        .sort()
        .flatMap((constraint) => {
            const value = constraints[constraint];
            return value.kind === "ref" ? [{ constraint, value: value.value }] : [];
        });
};

// --- Manifest ----------------------------------------------------------------------

/** Throws `INVALID_SHAPE` unless the context and scope use only what the service's manifest accepts. */
export const checkManifest = (context: string, scope: readonly ScopeEntry[], manifest: AuthorityManifest): void => {
    if (context !== manifest.context) throw invalidShape("context", `must be the manifest's context ${manifest.context}`);
    scope.forEach((entry, i) => {
        const accepted = Object.hasOwn(manifest.resources, entry.resource) ? manifest.resources[entry.resource] : undefined;
        if (!accepted) throw invalidShape(`scope[${i}].resource`, `${entry.resource} is not in the manifest`);
        entry.actions.forEach((action, j) => {
            if (!accepted.actions.includes(action)) throw invalidShape(`scope[${i}].actions[${j}]`, `${action} is not in the manifest`);
        });
        for (const [key, constraint] of Object.entries(entry.constraints)) {
            const kind = Object.hasOwn(accepted.constraints, key) ? accepted.constraints[key] : undefined;
            if (kind !== constraint.kind) throw invalidShape(`scope[${i}].constraints.${key}`, "is not in the manifest");
        }
    });
};
