// Sign in with a wallet, for a company's own apps: Orchard's and Tessera's admin
// apps. Anyone whose MOI Wallet account is registered on MOI can sign in: the
// phone signs a sign-in message, checked against the account's key on MOI
// (wallet-login.ts), and the browser gets a signed session cookie for 7 days.
//
// Each company runs its own: its own WalletConnect state, its own cookie secret.
// The MOI Authority Layer has nothing to do with it.

import QRCode from "qrcode";
import type { Express, NextFunction, Request, Response } from "express";
import { WalletLogin, cookieOf, mountWalletLogin, readSession, secretFile } from "./wallet-login.js";

export interface AdminAuthOptions {
    /** The company, for messages and the phone: "Orchard". */
    service: string;
    /** Names its files: "ORCHARD" keeps .data/orchard-admin-session-secret and orchard-admin-login-phones.json. */
    prefix: string;
    /** The session cookie's name. */
    cookie: string;
    /** The app's public address, shown on the phone. */
    url: string;
}

export class AdminAuth {
    readonly #secret: Buffer;
    readonly #login: WalletLogin;

    constructor(readonly options: AdminAuthOptions) {
        this.#secret = secretFile(`${options.prefix.toLowerCase()}-admin-session-secret`);
        this.#login = new WalletLogin({ service: options.service, key: `${options.prefix.toLowerCase()}-admin-login`, url: options.url });
        // Phones that signed in before a restart sign in again with one tap.
        void this.#login.init().catch((error: Error) => console.error(`[${options.service.toLowerCase()}] wallet sign-in:`, error.message));
    }

    /** The wallet account a session cookie names, if it is valid. */
    sessionOf(req: Request): string | undefined {
        return readSession(this.#secret, cookieOf(req, this.options.cookie));
    }

    /** For admin routes: a signed-in wallet, and a JSON body on writes (a form on another site can't send one). */
    require = (req: Request, res: Response, next: NextFunction) => {
        const account = this.sessionOf(req);
        if (!account) return void res.status(401).json({ error: `sign in to ${this.options.service}` });
        if (req.method !== "GET" && req.method !== "HEAD" && !req.is("application/json")) return void res.status(415).json({ error: "send JSON (content-type: application/json)" });
        res.locals.admin = account;
        next();
    };

    /** POST {base}/start, GET {base}/status, GET {base}/qr.svg, POST {base}/logout, GET {base}/me. */
    mount(app: Express, base: string) {
        mountWalletLogin(app, base, this.#login, this.options.cookie, this.#secret);
        /** The pairing QR, drawn for the browser that started its own sign-in. */
        app.get(`${base}/qr.svg`, async (req: Request, res: Response) => {
            const uri = String(req.query.uri ?? "");
            if (!uri.startsWith("wc:")) return void res.status(400).end();
            res.type("image/svg+xml").send(await QRCode.toString(uri, { type: "svg", margin: 1 }));
        });
    }
}
