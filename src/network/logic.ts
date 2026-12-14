// js-moi-sdk where its declared types and what the node returns disagree. Every
// conversion the network layer needs is here, each with the reason for it, so the
// rest of the layer is checked by the compiler.

import { type AbstractProvider, bytesToHex, LogicDriver, type LogicManifest, type Signer } from "js-moi-sdk";
import { toAccount } from "../core/ids.js";
import type { Account } from "../types.js";

export type Manifest = LogicManifest.Manifest;

/** A path into a logic's storage, from js-moi-sdk's entity builder. */
export type StoragePath = Parameters<NonNullable<LogicDriver["logicState"]>["get"]>[0];

/** The builder a storage path starts from. */
export type StorageBuilder = Parameters<StoragePath>[0];

/**
 * A manifest from JSON. js-moi-sdk types a manifest's modes as enums, which
 * JSON can't satisfy, though they are the same strings at runtime.
 */
export const asManifest = (json: unknown): Manifest => json as Manifest;

/** The manifest of a deployed logic, as JSON. */
export const fetchManifest = async (provider: AbstractProvider, logicId: Account): Promise<Manifest> => {
    const manifest = await provider.getLogicManifest(logicId, "JSON");
    if (typeof manifest === "string") throw new Error(`${logicId}: the node returned an encoded manifest, not JSON`);
    return manifest;
};

/**
 * A driver that only reads storage. js-moi-sdk accepts a provider here, and
 * reads without a signer, but declares the parameter as a Signer.
 */
export const readOnlyDriver = (logicId: Account, manifest: Manifest, provider: AbstractProvider): LogicDriver =>
    new LogicDriver(logicId, manifest, provider as unknown as Signer);

/** The account a signer signs as. */
export const accountOfSigner = async (signer: Pick<Signer, "getIdentifier">): Promise<Account> =>
    toAccount((await signer.getIdentifier()).toHex());

/** An identifier as a logic stores or emits it: raw bytes, or already hex. */
export const accountFromStored = (raw: unknown): Account => toAccount(raw instanceof Uint8Array ? bytesToHex(raw) : String(raw));

/**
 * The account an interaction's sender, or a log's participant, names, or
 * undefined when it names none. The node returns `{ id, ... }` for both, though
 * js-moi-sdk declares a string and an `address`.
 */
export const accountIdOf = (value: unknown): string | undefined =>
    (typeof value === "string" ? value : (value as { id?: string } | null)?.id)?.toLowerCase();
