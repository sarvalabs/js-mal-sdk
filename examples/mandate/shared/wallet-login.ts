// Sign in with your wallet: the identity every app here uses. The wallet account
// is the user. A login pairs the phone (QR, or a deep link on a phone) and then
// asks it to sign a short sign-in message; the signature is checked against the
// account's key on MOI, so a wallet can't claim someone else's address. The
// browser then gets a session cookie (signed, 7 days) that names the account.
//
// A wallet that signed in here before can sign in again with one tap: its phone
// session is still open, so the sign-in request goes straight to the phone.
//
// Each service runs its own logins, with its own WalletConnect state and cookie
// secret: Orchard and Tessera are separate participants, and so is the MOI
// Authority Layer.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Request, Response } from "express";
import { accountExists } from "./chain.js";
import { dataPath, readJson, writeAtomic, writeJson } from "./config.js";
import { EmulatedPhone, nextEmulatorMnemonic } from "./phone-emulator.js";
import { Phone, type PhoneLike } from "./phone.js";
import { newId, signInMessage, verifyMessage } from "./signed.js";

export type LoginState = "scan" | "sign" | "done" | "failed";

interface Login {
    id: string;
    phoneId: string;
    phone: PhoneLike;
    state: LoginState;
    account?: string;
    error?: string;
    createdAt: number;
}

const DAY = 24 * 3600;

/** A secret kept in .data/, made on first use. */
export const secretFile = (name: string): Buffer => {
    const path = dataPath(name);
    if (!existsSync(path)) writeAtomic(path, randomBytes(32).toString("hex"));
    return Buffer.from(readFileSync(path, "utf8").trim(), "hex");
};

/** A session cookie's value: the account and its expiry, signed. */
export const signSession = (secret: Buffer, account: string, ttlDays = 7) => {
    const body = `${account}.${Math.floor(Date.now() / 1000) + ttlDays * DAY}`;
    return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
};

/** The account a session cookie names, if its signature holds and it hasn't expired. */
export const readSession = (secret: Buffer, value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const [account, exp, mac] = value.split(".");
    if (!account || !exp || !mac) return undefined;
    const want = createHmac("sha256", secret).update(`${account}.${exp}`).digest("base64url");
    if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return undefined;
    if (Number(exp) < Date.now() / 1000) return undefined;
    return /^0x[0-9a-f]{64}$/.test(account) ? account : undefined;
};

export const cookieOf = (req: Request, name: string) =>
    (req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).find(([k]) => k === name)?.[1];

export interface WalletLoginOptions {
    /** How the app names itself, on the phone and in the sign-in message: "Orchard". */
    service: string;
    /** Prefix for its files and WalletConnect state: "orchard-login". */
    key: string;
    url: string;
}

export class WalletLogin {
    readonly #logins = new Map<string, Login>();
    /** Phones that signed in, by phone id: kept so a remembered wallet signs in with one tap, and survive a restart. */
    readonly #phones = new Map<string, { phone: PhoneLike; account: string }>();
    readonly #file: string;

    constructor(readonly options: WalletLoginOptions) {
        this.#file = `${options.key}-phones.json`;
    }

    /** Reconnects the phones that signed in before a restart. */
    async init() {
        for (const [phoneId, account] of Object.entries(readJson<Record<string, string>>(this.#file, {}))) {
            const phone = this.#make(phoneId);
            await phone.init().catch(() => {});
            if (phone.connected() && phone.account === account) this.#phones.set(phoneId, { phone, account });
        }
    }

    #make(phoneId: string): PhoneLike {
        const mnemonic = nextEmulatorMnemonic();
        if (mnemonic) return new EmulatedPhone(mnemonic);
        return new Phone(phoneId, {
            storage: `${phoneId}.json`,
            prefix: phoneId,
            app: { name: this.options.service, description: `Sign in to ${this.options.service} with your wallet`, url: this.options.url },
        });
    }

    #save() {
        writeJson(this.#file, Object.fromEntries([...this.#phones].map(([id, { account }]) => [id, account])));
    }

    /**
     * Starts a sign-in. With `remember` (an account this browser signed in with before) and that wallet's phone
     * still connected, the sign-in request goes straight to the phone: one tap. Otherwise, a QR to scan.
     */
    async start(remember?: string): Promise<{ login: string; mode: "scan" | "tap"; uri?: string }> {
        this.#sweep();
        const known = remember ? [...this.#phones].find(([, p]) => p.account === remember.toLowerCase() && p.phone.connected()) : undefined;
        if (known) {
            const login: Login = { id: newId("login"), phoneId: known[0], phone: known[1].phone, state: "sign", createdAt: Date.now() };
            this.#logins.set(login.id, login);
            void this.#prove(login);
            return { login: login.id, mode: "tap" };
        }
        const phoneId = `${this.options.key}-${randomBytes(6).toString("hex")}`;
        const phone = this.#make(phoneId);
        await phone.init();
        const uri = await phone.pair();
        const login: Login = { id: newId("login"), phoneId, phone, state: "scan", createdAt: Date.now() };
        this.#logins.set(login.id, login);
        void this.#prove(login);
        return { login: login.id, mode: "scan", uri };
    }

    /** Waits for the scan, then asks the phone to sign the sign-in message, and checks it on MOI. */
    async #prove(login: Login) {
        const until = Date.now() + 5 * 60_000;
        while (!login.phone.connected() && Date.now() < until) await new Promise((r) => setTimeout(r, 750));
        if (!login.phone.connected() || !login.phone.account) return this.#fail(login, "The QR code wasn't scanned in time. Try again.");
        const account = login.phone.account;
        if (!(await accountExists(account))) return this.#fail(login, "Your account isn't registered on MOI yet. Register it in MOI Wallet, then sign in again.");
        login.state = "sign";
        try {
            const message = signInMessage(this.options.service, account, randomBytes(12).toString("hex"));
            const signature = await login.phone.signMessage(message);
            const ok = await verifyMessage(account, message, signature);
            if (ok === null) return this.#fail(login, "MOI couldn't be reached to check your signature. Try again in a moment.");
            if (!ok) return this.#fail(login, "That signature doesn't match the account's key on MOI.");
        } catch (error) {
            const rejected = /reject|denied|declined|cancel/i.test((error as Error).message) || (error as { code?: number }).code === 5000;
            return this.#fail(login, rejected ? "You declined the sign-in on your phone." : `The sign-in didn't go through: ${(error as Error).message}`);
        }
        login.account = account;
        login.state = "done";
        this.#phones.set(login.phoneId, { phone: login.phone, account });
        this.#save();
    }

    #fail(login: Login, error: string) {
        login.state = "failed";
        login.error = error;
    }

    status(id: string) {
        const login = this.#logins.get(id);
        if (!login) return { state: "failed" as LoginState, error: "This sign-in has expired. Start again." };
        return { state: login.state, account: login.account, error: login.error };
    }

    /** A connected phone of this account (to sign a revoke from the web app, say). */
    phoneFor(account: string): PhoneLike | undefined {
        return [...this.#phones.values()].find((p) => p.account === account && p.phone.connected())?.phone;
    }

    #sweep() {
        for (const [id, login] of this.#logins) if (Date.now() - login.createdAt > 15 * 60_000) this.#logins.delete(id);
    }
}

/**
 * The routes an app's browser pages use to sign in, under `base` (e.g. "/auth"):
 *   POST start {remember?} → { login, mode, uri? }   GET status?login= → { state, account?, error? }
 *   POST logout                                      GET me → { account } or 401
 * A finished sign-in sets the session cookie.
 */
export const mountWalletLogin = (app: import("express").Express, base: string, login: WalletLogin, cookie: string, secret: Buffer) => {
    const secure = (req: Request) => req.secure || req.get("x-forwarded-proto") === "https";
    app.post(`${base}/start`, async (req: Request, res: Response) => {
        try {
            res.json(await login.start(typeof req.body?.remember === "string" ? req.body.remember : undefined));
        } catch (error) {
            res.status(400).json({ error: (error as Error).message });
        }
    });
    app.get(`${base}/status`, (req: Request, res: Response) => {
        const status = login.status(String(req.query.login ?? ""));
        if (status.state === "done" && status.account) {
            res.cookie(cookie, signSession(secret, status.account), { httpOnly: true, sameSite: "lax", secure: secure(req), maxAge: 7 * DAY * 1000, path: "/" });
        }
        res.json(status);
    });
    app.post(`${base}/logout`, (_req: Request, res: Response) => {
        res.clearCookie(cookie, { path: "/" });
        res.json({ ok: true });
    });
    app.get(`${base}/me`, (req: Request, res: Response) => {
        const account = readSession(secret, cookieOf(req, cookie));
        if (!account) return void res.status(401).json({ error: "sign in with your wallet" });
        res.json({ account });
    });
};
