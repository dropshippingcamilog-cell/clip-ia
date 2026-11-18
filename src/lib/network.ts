import { setDefaultResultOrder } from "node:dns";
import * as tls from "node:tls";

// Some networks hand out IPv6 addresses that do not actually work: every request to a provider (OpenRouter,
// Groq…) then waits for a connect timeout and fails. Trying IPv4 first avoids it and costs nothing elsewhere.
// Set PREFER_IPV4=false in .env to go back to Node's default order.
if (process.env.PREFER_IPV4 !== "false") setDefaultResultOrder("ipv4first");

// Networks that inspect HTTPS (company proxies, antivirus) re-sign sites with a root certificate installed in
// Windows. Node only trusts its own list, so those connections fail ("self-signed certificate in chain").
// Adding the system's certificates keeps verification on and trusts exactly what Windows trusts.
// Set USE_SYSTEM_CA=false in .env to use only Node's list.
type CaApi = { getCACertificates?: (type: "default" | "system") => string[]; setDefaultCACertificates?: (certs: string[]) => void };
const caApi = tls as unknown as CaApi;
if (process.env.USE_SYSTEM_CA !== "false" && caApi.getCACertificates && caApi.setDefaultCACertificates) {
  try {
    caApi.setDefaultCACertificates([...new Set([...caApi.getCACertificates("default"), ...caApi.getCACertificates("system")])]);
  } catch {
    // Older Node or no access to the system store: keep Node's own list.
  }
}
