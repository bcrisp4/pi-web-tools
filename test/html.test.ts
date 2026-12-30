import { describe, expect, test } from "vitest";
import { extractDocumentText } from "../html.js";
import { WebPolicyError } from "../policy.js";

describe("document extraction", () => {
  test("returns visible HTML text without executable or hidden document sections", () => {
    const text = extractDocumentText(
      "text/html; charset=utf-8",
      "<html><head><title>Page</title><style>.x{display:none}</style></head>" +
        "<body><nav>Menu</nav><main><h1>Guide</h1><p>Useful <b>text</b>.</p></main>" +
        "<script>alert('x')</script><noscript>Fallback</noscript></body></html>",
    );

    expect(text).toBe("Guide\n\nUseful text.");
  });

  test("normalizes plain text whitespace", () => {
    expect(extractDocumentText("text/plain", " First\r\n\r\n\r\nSecond \t value "))
      .toBe("First\n\nSecond value");
  });

  test.each(["text/markdown", "text/x-markdown"]) ("accepts Markdown content type %s", (contentType) => {
    expect(extractDocumentText(`${contentType}; charset=utf-8`, "# Guide\n\nUseful **text**."))
      .toBe("# Guide\n\nUseful **text**.");
  });

  test("accepts JSON with a charset", () => {
    expect(extractDocumentText("application/json; charset=utf-8", '{"rate":0.78}'))
      .toBe('{"rate":0.78}');
  });

  test.each(["application/pdf", "image/png", "application/octet-stream", ""]) 
  ("rejects unsupported content type %s", (contentType) => {
    expect(() => extractDocumentText(contentType, "body")).toThrow(WebPolicyError);
  });
});
