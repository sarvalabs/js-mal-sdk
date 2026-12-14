// Accounts, DIDs and record ids. Input is normalized to lowercase hex; anything else is refused.
//
// An id names the account that holds the record, which tells a reader where to
// look and nothing more: a record is genuine only if that account stores it
// under exactly that id.

import { invalidArgument } from "../errors.js";
import type { Account, AgentId, AuthorityId, DelegationId, DID, GrantId } from "../types.js";

const HEX64 = /^(?:0x)?([0-9a-fA-F]{64})$/;
const MOI_DID = /^did:moi:([0-9a-fA-F]{64})$/;
const RECORD_ID = /^(grt|del)_([0-9a-fA-F]{64})_([1-9][0-9]{0,15})$/;
const AGENT_ID = /^agent_[1-9][0-9]{0,15}$/;

export type RecordKind = "grant" | "delegation";

export interface ParsedId {
    readonly kind: RecordKind;
    /** The account that wrote the record and holds it. */
    readonly owner: Account;
    /** The record's number in the owner's account, from 1. */
    readonly seq: number;
}

export const toAccount = (value: string): Account => {
    const match = HEX64.exec(String(value));
    if (!match) throw invalidArgument(`not an account: ${value}`);
    return `0x${match[1]!.toLowerCase()}`;
};

export const isDid = (value: unknown): value is DID => typeof value === "string" && MOI_DID.test(value);

/** The DID of an account. */
export const didOf = (account: string): DID => `did:moi:${toAccount(account).slice(2)}`;

/** The account behind a DID. */
export const accountOf = (did: string): Account => {
    const match = MOI_DID.exec(String(did));
    if (!match) throw invalidArgument(`not a did:moi DID: ${did}`);
    return `0x${match[1]!.toLowerCase()}`;
};

/** A DID in its canonical lowercase form. */
export const toDid = (value: string): DID => didOf(accountOf(value));

export const parseId = (id: string): ParsedId => {
    const match = RECORD_ID.exec(String(id));
    const seq = Number(match?.[3]);
    if (!match || !Number.isSafeInteger(seq)) throw invalidArgument(`not a grant or delegation id: ${id}`);
    return { kind: match[1] === "grt" ? "grant" : "delegation", owner: `0x${match[2]!.toLowerCase()}`, seq };
};

export const buildId = <K extends RecordKind>(kind: K, owner: string, seq: number): K extends "grant" ? GrantId : DelegationId =>
    `${kind === "grant" ? "grt" : "del"}_${toAccount(owner).slice(2)}_${seq}` as K extends "grant" ? GrantId : DelegationId;

/** A grant or delegation id in its canonical lowercase form. */
export const toAuthorityId = (id: string): AuthorityId => {
    const { kind, owner, seq } = parseId(id);
    return buildId(kind, owner, seq);
};

export const toGrantId = (id: string): GrantId => {
    const parsed = parseId(id);
    if (parsed.kind !== "grant") throw invalidArgument(`not a grant id: ${id}`);
    return buildId("grant", parsed.owner, parsed.seq);
};

export const toDelegationId = (id: string): DelegationId => {
    const parsed = parseId(id);
    if (parsed.kind !== "delegation") throw invalidArgument(`not a delegation id: ${id}`);
    return buildId("delegation", parsed.owner, parsed.seq);
};

export const isGrantId = (id: string): id is GrantId => RECORD_ID.test(id) && id.startsWith("grt_");
export const isDelegationId = (id: string): id is DelegationId => RECORD_ID.test(id) && id.startsWith("del_");

export const toAgentId = (value: string): AgentId => {
    if (!AGENT_ID.test(String(value))) throw invalidArgument(`not an agent id: ${value}`);
    return value as AgentId;
};
