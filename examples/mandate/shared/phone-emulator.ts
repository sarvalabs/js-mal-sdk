// FOR AUTOMATED TESTS ONLY. Stands in for your phone so scripts/e2e.ts can play
// every scene without a person tapping Approve. It signs the same JSON the
// real phone receives, with a throwaway test key from PHONE_EMULATOR_MNEMONIC.
// Never set that in a demo: the whole point is that your key is on your phone.

import { Wallet } from "js-moi-sdk";
import { didOf } from "js-mal-sdk";
import { padKey, provider } from "./chain.js";
import { toWire, type PhoneLike } from "./phone.js";

/** How long the emulated "tap" takes, so the console shows the approval banner. */
const TAP_MS = 1200;

/** Every emulated phone a test makes, in order: the first gets the first mnemonic, and so on (cycling). */
let made = 0;
export const nextEmulatorMnemonic = () => {
    const list = (process.env.PHONE_EMULATOR_MNEMONICS ?? process.env.PHONE_EMULATOR_MNEMONIC ?? "").split(",").map((m) => m.trim()).filter(Boolean);
    return list.length ? list[made++ % list.length] : undefined;
};

export class EmulatedPhone implements PhoneLike {
    #wallet: Wallet | undefined;
    #account: string | undefined;
    #paired = false;
    /** Reject the next N signing requests (any emulated phone), as if the user tapped Reject. */
    static rejectNext = 0;

    constructor(readonly mnemonic: string) {}

    get account() {
        return this.#paired ? this.#account : undefined;
    }

    get did() {
        return this.account ? didOf(this.account) : undefined;
    }

    get pairingUri() {
        return undefined;
    }

    connected() {
        return this.#paired;
    }

    async init() {
        this.#wallet = padKey(await Wallet.fromMnemonic(this.mnemonic));
        this.#wallet.connect(provider);
        this.#account = (await this.#wallet.getIdentifier()).toHex().toLowerCase();
        console.log(`[phone] EMULATOR (tests only): ${this.#account}`);
    }

    async pair() {
        setTimeout(() => (this.#paired = true), TAP_MS);
        return "wc:emulator@2";
    }

    async disconnect() {
        this.#paired = false;
    }

    async signMessage(message: string) {
        if (!this.#paired) throw new Error("your phone isn't connected");
        await new Promise((r) => setTimeout(r, TAP_MS / 2));
        if (EmulatedPhone.rejectNext > 0) {
            EmulatedPhone.rejectNext--;
            throw Object.assign(new Error("User rejected the request"), { code: 5000 });
        }
        // As MOI Wallet does: the message's bytes, signed with the account's key.
        return this.#wallet!.sign(Buffer.from(message), 0, this.#wallet!.signingAlgorithms.ecdsa_secp256k1);
    }

    async signInteraction(ixObject: unknown) {
        if (!this.#paired) throw new Error("your phone isn't connected; call connect_wallet first");
        await new Promise((r) => setTimeout(r, TAP_MS));
        if (EmulatedPhone.rejectNext > 0) {
            EmulatedPhone.rejectNext--;
            throw Object.assign(new Error("User rejected the request"), { code: 5000 });
        }
        const signed = await this.#wallet!.signInteraction(toWire(ixObject) as never, this.#wallet!.signingAlgorithms.ecdsa_secp256k1);
        return { ix_args: signed.ix_args, signatures: signed.signatures };
    }
}
