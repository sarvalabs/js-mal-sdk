// Prints the links to give people: the three connectors to add in Claude, the apps to open in a
// browser, and Orchard's and Tessera's APIs. Every app signs in with MOI Wallet: in the web app
// each person sees only their own data; Orchard's and Tessera's admin apps open to any wallet.
//
//   npm run share

import { config } from "../shared/config.js";

const local = (url: string) => /localhost|127\.0\.0\.1/.test(url);
const links = [config.public.web(), config.public.mal(), config.public.orchard(), config.public.tessera()];
if (links.some(local)) {
    console.log("\nSome links are local only: set WEB_, MAL_, ORCHARD_ and TESSERA_PUBLIC_URL in .env to the gateway's public address (ngrok or your domain).");
}
console.log(`
Connectors (Claude → Settings → Connectors → Add custom connector):

  MOI Authority Layer   ${config.public.mal()}/mcp      (asks you to sign in once)
  Orchard               ${config.public.orchard()}/mcp
  Tessera               ${config.public.tessera()}/mcp

Apps:

  Mandate               ${config.public.web()}/                  (sign in with MOI Wallet)
  Orchard Merchant Center ${config.public.orchard()}/    (sign in with MOI Wallet)
  Tessera Dashboard     ${config.public.tessera()}/      (sign in with MOI Wallet)

APIs (OpenAPI):

  Orchard               ${config.public.orchard()}/api/v1/docs
  Tessera               ${config.public.tessera()}/api/v1/docs

If the public address changes (ngrok restarts, a new domain): update the *_PUBLIC_URL values in .env, restart, and run npm run share again.
`);
