import { describe, expect, test } from "vitest";
import {
  WebPolicyError,
  assertPublicAddresses,
  validateInitialUrl,
  validateRedirectUrl,
} from "../src/policy.js";

describe("initial URL policy", () => {
  test.each([
    ["not-a-url", "URL"],
    ["file:///etc/passwd", "scheme"],
    ["https://user:pass@example.com/", "credentials"],
    ["https://example.com/#private", "fragment"],
    ["http://example.com:443/", "port"],
    ["https://127.0.0.1/", "IP literal"],
    ["https://[::1]/", "IP literal"],
    ["https://[2606:4700:4700::1111]/", "IP literal"],
    ["https://localhost/", "local hostname"],
    ["https://sub.localhost/", "local hostname"],
    ["https://service.internal/", "public suffix"],
    ["https://com/", "public suffix"],
    ["https://co.uk/", "public suffix"],
  ])("rejects %s", (url, reason) => {
    expect(() => validateInitialUrl(url)).toThrow(WebPolicyError);
    expect(() => validateInitialUrl(url)).toThrow(reason);
  });

  test("accepts a public HTTPS URL", () => {
    expect(validateInitialUrl("https://docs.example.com/path?q=value").href)
      .toBe("https://docs.example.com/path?q=value");
  });
});

describe("redirect URL policy", () => {
  test("resolves a relative redirect", () => {
    expect(validateRedirectUrl("../guide", new URL("https://example.com/docs/start")).href)
      .toBe("https://example.com/guide");
  });
});

describe("DNS address policy", () => {
  test.each([
    ["0.0.0.0", 4],
    ["127.0.0.1", 4],
    ["10.0.0.8", 4],
    ["169.254.1.1", 4],
    ["100.64.0.1", 4],
    ["192.0.2.1", 4],
    ["255.255.255.255", 4],
    ["::", 6],
    ["::1", 6],
    ["fc00::1", 6],
    ["fe80::1", 6],
    ["2001:db8::1", 6],
    ["2002:7f00:1::1", 6],
    ["64:ff9b::127.0.0.1", 6],
    ["::ffff:127.0.0.1", 6],
    ["::ffff:1.1.1.1", 6],
  ])("rejects %s", (address, family) => {
    expect(() => assertPublicAddresses([{ address, family: family as 4 | 6 }])).toThrow(WebPolicyError);
  });

  test("accepts public IPv4 and IPv6 addresses", () => {
    expect(() => assertPublicAddresses([
      { address: "1.1.1.1", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ])).not.toThrow();
  });
});
