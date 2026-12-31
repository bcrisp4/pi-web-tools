import { describe, expect, test } from "vitest";
import { assertSupportedContentType, extractDocumentText } from "../src/html.js";
import { WebPolicyError } from "../src/policy.js";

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

  test("extracts text from deeply nested markup without exhausting the call stack", () => {
    const html = "<main>" + "<span>".repeat(6000) + "Text" + "</span>".repeat(6000) + "</main>";
    expect(extractDocumentText("text/html", html)).toBe("Text");
  });

  test("selects the first visible main region and decodes entities", () => {
    const html = '<nav><article>Menu</article></nav>Intro<div role="main">A &amp; B</div><article>Other</article>';
    expect(extractDocumentText("text/html", html)).toBe("A & B");
  });

  test("normalizes plain text whitespace", () => {
    expect(extractDocumentText("text/plain", " First\r\n\r\n\r\nSecond \t value "))
      .toBe("First\n\nSecond value");
  });

  test.each(["text/markdown", "text/x-markdown"]) ("accepts Markdown content type %s", (contentType) => {
    expect(extractDocumentText(`${contentType}; charset=utf-8`, "# Guide\n\nUseful **text**."))
      .toBe("# Guide\n\nUseful **text**.");
  });

  test("accepts JSON with a charset and preserves internal string whitespace", () => {
    expect(extractDocumentText("application/json; charset=utf-8", '{\n  "msg": "hello   world"\n}'))
      .toBe('{\n  "msg": "hello   world"\n}');
  });

  test("preserves indentation in Markdown lists and code blocks", () => {
    const md = "- item\n  - nested\n\n```py\ndef f():\n    return 1\n```\n";
    expect(extractDocumentText("text/markdown; charset=utf-8", md)).toBe(md.trim());
  });

  test("preserves line breaks for <br> and separates HTML table cells", () => {
    const html = "<body><main><p>Line 1<br>Line 2</p><table><tr><th>Name</th><th>Age</th></tr><tr><td>Alice</td><td>30</td></tr></table></main></body>";
    expect(extractDocumentText("text/html", html)).toBe("Line 1\nLine 2\n\nName Age\nAlice 30");
  });

  test.each(["application/pdf", "image/png", "application/octet-stream", ""])
  ("rejects unsupported content type %s", (contentType) => {
    expect(() => assertSupportedContentType(contentType)).toThrow(WebPolicyError);
    expect(() => extractDocumentText(contentType, "body")).toThrow(WebPolicyError);
  });
});
