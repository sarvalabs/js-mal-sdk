// Bytes a registry write adds to the sender's storage, which lock KMOI as
// collateral. PISA stores each map entry under its own 32-byte key; the extra
// bytes below were measured from the contract, and test/core.test.js checks this
// formula against that recording, test/fixtures/contract-storage.json.

import { Polorizer } from "js-polo";

const KEY_BYTES = 32;
/** An account's first record of a kind also creates its counter and record map. */
const FIRST_RECORD_BYTES = 72;
const REVOKE_EXTRA_BYTES = 3;
/** An account's first revocation of a kind also creates the revocation map. */
const FIRST_REVOCATION_BYTES = 32;

const poloLength = (value: Uint8Array | number, kind: "bytes" | "integer"): number => {
    const polorizer = new Polorizer();
    polorizer.polorize(value, { kind });
    return polorizer.bytes().length;
};

/** Bytes added by storing an encoded record. `first` when the sender holds no record of that kind yet. */
export const createdBytes = (record: Uint8Array, first: boolean): number =>
    KEY_BYTES + poloLength(record, "bytes") + (first ? FIRST_RECORD_BYTES : 0);

/**
 * Bytes added by a revocation at time `now`. Whether it is the sender's first
 * revocation can't be read cheaply, so this assumes it is: an upper bound.
 */
export const revokedBytes = (now: number): number =>
    KEY_BYTES + poloLength(now, "integer") + REVOKE_EXTRA_BYTES + FIRST_REVOCATION_BYTES;
