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
  if (ipaddr.isValid(normalized)) {
    throw new WebPolicyError("IP literal", hostname);
  }
  const parsed = parseDomain(normalized);
  if (!parsed.publicSuffix || !parsed.isIcann) {
    throw new WebPolicyError("public suffix", hostname);
  }
  return normalized;
}

export function validateInitialUrl(input: string): URL {
  return validateUrl(new URL(input), "initial URL");
}

export function validateRedirectUrl(location: string, base: URL): URL {
  return validateUrl(new URL(location, base), "redirect URL");
}

export function assertPublicAddress(address: string): void {
  const parsed = ipaddr.process(address);
  const range = parsed.range();
  if (range !== "unicast") {
    throw new WebPolicyError("non-public address", `${address} is ${range}`);
  }
}

export function assertPublicAddresses(addresses: DnsAddress[]): void {
  if (addresses.length === 0) throw new WebPolicyError("DNS", "no addresses returned");
  for (const { address } of addresses) assertPublicAddress(address);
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
