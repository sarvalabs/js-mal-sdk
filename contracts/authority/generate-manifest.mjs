// Compiles this contract and refreshes both of its manifests: authority_registry.yaml,
// which the lab tests deploy from, and src/manifest.ts, which the SDK ships.
// Needs `coco` on PATH.
//
//   npm run generate:manifest

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = new URL("./", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "mal-manifest-"));
const compile = (...args) => execFileSync("coco", ["compile", ...args], { cwd: work, stdio: "ignore" });
try {
    for (const file of ["coco.nut", "authority_registry.coco"]) copyFileSync(join(source, file), join(work, file));

    compile();
    copyFileSync(join(work, "authority_registry.yaml"), join(source, "authority_registry.yaml"));

    compile("--fileform", "json");
    const manifest = JSON.parse(readFileSync(join(work, "authority_registry.json"), "utf8"));
    writeFileSync(
        new URL("../../src/manifest.ts", import.meta.url),
        "// Generated from contracts/authority by contracts/authority/generate-manifest.mjs. Do not edit.\n\n" +
            "/** The compiled AuthorityRegistry manifest. */\n" +
            `export const REGISTRY_MANIFEST: Readonly<Record<string, unknown>> = ${JSON.stringify(manifest)};\n`,
    );
} finally {
    rmSync(work, { recursive: true, force: true });
}
