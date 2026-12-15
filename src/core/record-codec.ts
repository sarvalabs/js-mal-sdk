// The registry's wire format. A record is stored as one POLO-encoded `Grant`
// or `Delegation` value (see contracts/authority), which keeps the KMOI locked
// for it low; this module encodes scopes for writes and decodes stored records.
//
// Decoding is strict: the registry stores whatever it is sent, so anything the
// SDK would not have written (an unknown kind, a value outside its kind, a
// repeated key, an out-of-range number) is malformed rather than guessed at.

import { bytesToHex, ElementDescriptor, hexToBytes, Schema } from "js-moi-sdk";
import { Depolorizer, Polorizer, type Schema as PoloSchema } from "js-polo";
import { ErrorCode, MalError } from "../errors.js";
import { REGISTRY_MANIFEST } from "../manifest.js";
import type { AuthorityId, ConstraintValue, DID, GrantId, ScopeEntry } from "../types.js";
import { accountOf, didOf } from "./ids.js";

/** What a stored grant holds. Its id, issuer and status come from where it is stored. */
export interface GrantBody {
    readonly context: string;
    readonly grantees: readonly DID[];
    readonly scope: readonly ScopeEntry[];
    readonly maxDelegationDepth: number;
    readonly createdAt: number;
    readonly expiresAt: number;
}

/**
 * What a stored delegation holds. Its id, issuer and status come from where it
 * is stored. At depth 1 the parent is the grant: the registry stores an empty
 * `parent_id` there, and this reads it back as `grantId`.
 */
export interface DelegationBody {
    readonly grantId: GrantId;
    readonly parentId: AuthorityId;
    readonly depth: number;
    readonly delegateeDid: DID;
    readonly scope: readonly ScopeEntry[];
    readonly canDelegate: boolean;
    readonly createdAt: number;
    readonly expiresAt: number;
}

// --- Wire types, as the contract declares them -----------------------------------

const KIND_CODES = { string: 1, number: 2, boolean: 3, strings: 4, numbers: 5, ref: 6 } as const;
const KIND_NAMES = ["", "string", "number", "boolean", "strings", "numbers", "ref"] as const;

/** One value or a list: strings go in `strings`, numbers in `numbers`, a single value as one item. */
interface WireConstraint {
    key: string;
    kind: number;
    strings: string[];
    numbers: number[];
    flag: boolean;
}

export interface WireScopeEntry {
    resource: string;
    actions: string[];
    constraints: WireConstraint[];
}

const toWireConstraint = (key: string, value: ConstraintValue): WireConstraint => {
    const wire: WireConstraint = { key, kind: KIND_CODES[value.kind], strings: [], numbers: [], flag: false };
    switch (value.kind) {
        case "string":
        case "ref":
            wire.strings = [value.value];
            break;
        case "number":
            wire.numbers = [value.value];
            break;
        case "boolean":
            wire.flag = value.value;
            break;
        case "strings":
            wire.strings = [...value.value];
            break;
        case "numbers":
            wire.numbers = [...value.value];
    }
    return wire;
};

export const toWireScope = (scope: readonly ScopeEntry[]): WireScopeEntry[] =>
    scope.map((entry) => ({
        resource: entry.resource,
        actions: [...entry.actions],
        constraints: Object.entries(entry.constraints).map(([key, value]) => toWireConstraint(key, value)),
    }));

// --- POLO schemas, built from the contract's own manifest ------------------------

let schemas: { grant: PoloSchema; delegation: PoloSchema } | undefined;

const schemaOf = (kind: "grant" | "delegation"): PoloSchema => {
    if (!schemas) {
        const descriptor = new ElementDescriptor((REGISTRY_MANIFEST as { elements: never }).elements);
        const parse = (type: string) => Schema.parseDataType(type, descriptor.getClassDefs(), descriptor.getElements()) as PoloSchema;
        schemas = { grant: parse("class.Grant"), delegation: parse("class.Delegation") };
    }
    return schemas[kind];
};

type Fields = Record<string, PoloSchema>;

/**
 * A class value as coco's `polorize` stores it: a document of its fields, each
 * encoded the same way. The SDK always sends every field, so every field is stored.
 */
const documentFields = (value: Record<string, unknown>, schema: PoloSchema): Record<string, Uint8Array> =>
    Object.fromEntries(
        Object.entries(schema.fields as Fields).map(([field, fieldSchema]) => [field, encodeValue(value[field], fieldSchema)]),
    );

/** A scalar or list the schema describes; the scope was validated before it is encoded. */
type PoloValue = Parameters<Polorizer["polorize"]>[0];

const encodeValue = (value: unknown, schema: PoloSchema): Uint8Array => {
    const polorizer = new Polorizer();
    const items = (schema.fields as Fields | undefined)?.values;
    if (schema.kind === "struct") {
        polorizer.polorizeDocument(documentFields(value as Record<string, unknown>, schema));
    } else if (schema.kind === "array" && items?.kind === "struct" && (value as unknown[]).length > 0) {
        for (const item of value as Record<string, unknown>[]) polorizer.polorizeDocument(documentFields(item, items));
        return polorizer.packed();
    } else {
        polorizer.polorize(value as PoloValue, schema);
    }
    return polorizer.bytes();
};

const encode = (kind: "grant" | "delegation", value: object): Uint8Array => encodeValue(value, schemaOf(kind));

/** A DID as the registry stores it: the account's 32 bytes. */
const identifierOf = (did: DID): Uint8Array => hexToBytes(accountOf(did));

/** The parent as the registry stores it: empty at depth 1, where it is the grant. */
export const wireParentId = (body: Pick<DelegationBody, "depth" | "parentId">): string => (body.depth === 1 ? "" : body.parentId);

export const encodeGrantBody = (body: GrantBody): Uint8Array =>
    encode("grant", {
        context: body.context,
        grantees: body.grantees.map(identifierOf),
        scope: toWireScope(body.scope),
        max_delegation_depth: body.maxDelegationDepth,
        created_at: body.createdAt,
        expires_at: body.expiresAt,
    });

export const encodeDelegationBody = (body: DelegationBody): Uint8Array =>
    encode("delegation", {
        grant_id: body.grantId,
        parent_id: wireParentId(body),
        depth: body.depth,
        delegatee: identifierOf(body.delegateeDid),
        scope: toWireScope(body.scope),
        can_delegate: body.canDelegate,
        created_at: body.createdAt,
        expires_at: body.expiresAt,
    });

// --- Decoding --------------------------------------------------------------------

class Malformed extends Error {}

const malformed = (problem: string): never => {
    throw new Malformed(problem);
};

const u64 = (raw: unknown, field: string): number => {
    const value = typeof raw === "bigint" ? Number(raw) : raw;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) malformed(`${field} is out of range`);
    return value as number;
};

const text = (raw: unknown, field: string): string => (typeof raw === "string" ? raw : malformed(`${field} is not text`));

const did = (raw: unknown, field: string): DID =>
    raw instanceof Uint8Array && raw.length === 32 ? didOf(bytesToHex(raw)) : malformed(`${field} is not an account`);

const list = (raw: unknown, field: string): unknown[] =>
    raw == null ? [] : Array.isArray(raw) ? raw : malformed(`${field} is not a list`);

const constraintOf = (raw: Record<string, unknown>, field: string): ConstraintValue => {
    const kind = KIND_NAMES[u64(raw.kind, `${field}.kind`)] || malformed(`${field} has an unknown kind`);
    const strings = list(raw.strings, field).map((item) => text(item, field));
    const numbers = list(raw.numbers, field).map((item) => u64(item, field));
    const usesStrings = kind === "string" || kind === "strings" || kind === "ref";
    const usesNumbers = kind === "number" || kind === "numbers";
    const stray = (!usesStrings && strings.length > 0) || (!usesNumbers && numbers.length > 0) || (kind !== "boolean" && raw.flag === true);
    if (stray) malformed(`${field} holds a value outside its kind`);
    const single = <T>(values: T[]): T => (values.length === 1 ? values[0] : malformed(`${field} must hold exactly one value`));
    switch (kind) {
        case "string":
        case "ref":
            return { kind, value: single(strings) };
        case "number":
            return { kind, value: single(numbers) };
        case "boolean":
            return { kind, value: raw.flag === true };
        case "strings":
            return { kind, value: strings };
        case "numbers":
            return { kind, value: numbers };
    }
};

const scopeOf = (raw: unknown): ScopeEntry[] =>
    list(raw, "scope").map((item, i) => {
        const entry = item as Record<string, unknown>;
        const constraints: Record<string, ConstraintValue> = {};
        for (const wire of list(entry.constraints, `scope[${i}].constraints`) as Record<string, unknown>[]) {
            const key = text(wire.key, `scope[${i}].constraints key`);
            if (Object.hasOwn(constraints, key)) malformed(`scope[${i}] repeats constraint ${key}`);
            constraints[key] = constraintOf(wire, `scope[${i}].constraints.${key}`);
        }
        return {
            resource: text(entry.resource, `scope[${i}].resource`),
            actions: list(entry.actions, `scope[${i}].actions`).map((action) => text(action, `scope[${i}].actions`)),
            constraints,
        };
    });

const decode = <T>(kind: "grant" | "delegation", bytes: Uint8Array, build: (raw: Record<string, unknown>) => T): T => {
    try {
        return build(new Depolorizer(bytes).depolorize(schemaOf(kind)) as Record<string, unknown>);
    } catch (error) {
        const problem = error instanceof Malformed ? error.message : "cannot be decoded";
        throw new MalError(ErrorCode.BROKEN_CHAIN, `stored ${kind} is malformed: ${problem}`);
    }
};

/** Decodes a stored grant. Throws `BROKEN_CHAIN` for one the SDK would not have written. */
export const decodeGrantBody = (bytes: Uint8Array): GrantBody =>
    decode("grant", bytes, (raw) => ({
        context: text(raw.context, "context"),
        grantees: list(raw.grantees, "grantees").map((grantee) => did(grantee, "grantees")),
        scope: scopeOf(raw.scope),
        maxDelegationDepth: u64(raw.max_delegation_depth, "max_delegation_depth"),
        createdAt: u64(raw.created_at, "created_at"),
        expiresAt: u64(raw.expires_at, "expires_at"),
    }));

/** Decodes a stored delegation. Throws `BROKEN_CHAIN` for one the SDK would not have written. */
export const decodeDelegationBody = (bytes: Uint8Array): DelegationBody =>
    decode("delegation", bytes, (raw) => {
        const grantId = text(raw.grant_id, "grant_id") as GrantId;
        const depth = u64(raw.depth, "depth");
        const parentId = text(raw.parent_id ?? "", "parent_id");
        if ((depth === 1) !== (parentId === "")) malformed("parent_id must be empty exactly at depth 1");
        return {
            grantId,
            parentId: (depth === 1 ? grantId : parentId) as AuthorityId,
            depth,
            delegateeDid: did(raw.delegatee, "delegatee"),
            scope: scopeOf(raw.scope),
            canDelegate: raw.can_delegate === true,
            createdAt: u64(raw.created_at, "created_at"),
            expiresAt: u64(raw.expires_at, "expires_at"),
        };
    });
