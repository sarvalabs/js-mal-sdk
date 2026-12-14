// MoiAuthorityRegistry against a stubbed node, replaying logs recorded on devnet.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { REGISTRY_MANIFEST } from "../dist/index.js";
import { MoiAuthorityRegistry } from "../dist/network/moi-authority-registry.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/devnet-logs.json", import.meta.url), "utf8"));

/** A node that serves one recording. Anything else it is asked reads as never written. */
const nodeFor = ({ logs, tesseracts, receipts }) =>
    new Proxy(
        {
            getLogicManifest: async () => REGISTRY_MANIFEST,
            getLogs: async () => logs,
            getTesseract: async (_withIxns, _withCommit, { tesseract_hash }) => tesseracts[tesseract_hash],
            getInteractionReceipt: async (hash) => receipts[hash],
        },
        {
            get: (target, name) =>
                target[name] ??
                (async () => {
                    throw new Error("key not found");
                }),
        },
    );

const eventsOf = async (recording) => {
    const registry = await MoiAuthorityRegistry.open(fixture.registry, nodeFor(recording), null, { fuelPrice: 1 });
    return registry.events(recording.account, 0, 9);
};

describe("registry events", () => {
    it("keeps an event whose interaction committed, with that interaction's hash", async () => {
        const [event, ...rest] = await eventsOf(fixture.committed);
        const [ix] = Object.values(fixture.committed.tesseracts)[0].ixns;
        assert.equal(rest.length, 0);
        assert.equal(event.name, "GrantCreated");
        assert.equal(event.account, fixture.committed.account);
        assert.equal(event.ixHash, ix.hash);
    });

    it("drops events whose interaction reverted", async () => {
        assert.equal(fixture.reverted.logs.length, 3);
        assert.deepEqual(await eventsOf(fixture.reverted), []);
    });

    it("lets the registry's state decide when a tesseract holds both", async () => {
        const { logs, tesseracts, receipts } = fixture.reverted;
        const [failed] = tesseracts[logs[0].ts_hash].ixns;
        const mixed = {
            ...fixture.reverted,
            logs: [logs[0]],
            tesseracts: { [logs[0].ts_hash]: { ixns: [failed, { hash: "0xc0ffee", sender: failed.sender }] } },
            receipts: { ...receipts, "0xc0ffee": { status: 0 } },
        };
        // The delegation it names was never stored, so the event is the reverted one.
        assert.deepEqual(await eventsOf(mixed), []);
    });
});
