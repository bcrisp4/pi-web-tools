import ipaddr from "ipaddr.js";
import { parse as parseDomain } from "tldts";

export interface DnsAddress {
  address: string;
  family: 4 | 6;
}

export class WebPolicyError extends Error {
  constructor(readonly rule: string, detail: string) {
    super(`web_fetch blocked by ${rule}: ${detail}`);
  }
}

export function normalizeHostname(hostname: string): string {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (!normalized || normalized === "localhost" || normalized.endsWith(".localhost")) {
    throw new WebPolicyError("local hostname", hostname);
  }
  const ipCandidate =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;
  if (ipaddr.isValid(ipCandidate)) {
    throw new WebPolicyError("IP literal", hostname);
  }
  const parsed = parseDomain(normalized);
  if (!parsed.domain || !parsed.publicSuffix || !parsed.isIcann) {
    throw new WebPolicyError("public suffix", hostname);
  }
  return normalized;
}

export function validateInitialUrl(input: string): URL {
  return validateUrl(parseUrl(input, undefined, "initial URL"), "initial URL");
}

export function validateRedirectUrl(location: string, base: URL): URL {
  return validateUrl(parseUrl(location, base, "redirect URL"), "redirect URL");
}

export function assertPublicAddress(address: string): void {
  // Use ipaddr.parse (not ipaddr.process) so all IPv4-mapped IPv6 addresses
  // report range "ipv4Mapped" and are rejected alongside other non-unicast ranges.
  const parsed = ipaddr.parse(address);
  const range = parsed.range();
  if (range !== "unicast") {
    throw new WebPolicyError("non-public address", `${address} is ${range}`);
  }
}

export function assertPublicAddresses(addresses: DnsAddress[]): asserts addresses is [DnsAddress, ...DnsAddress[]] {
  if (addresses.length === 0) throw new WebPolicyError("DNS", "no addresses returned");
  for (const { address } of addresses) assertPublicAddress(address);
}

function parseUrl(input: string, base: URL | undefined, stage: string): URL {
  try {
    return base ? new URL(input, base) : new URL(input);
  } catch {
    throw new WebPolicyError("URL", `${stage} is malformed`);
  }
}

function validateUrl(url: URL, stage: string): URL {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebPolicyError("scheme", `${stage} uses ${url.protocol}`);
  }
  if (url.username || url.password) throw new WebPolicyError("credentials", stage);
  if (url.hash) throw new WebPolicyError("fragment", stage);
  if (url.port) throw new WebPolicyError("port", `${stage} uses ${url.port}`);
  normalizeHostname(url.hostname);
  return url;
}
