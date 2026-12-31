import { parse, type DefaultTreeAdapterMap } from "parse5";
import { WebPolicyError } from "./policy.js";

const REMOVED_ELEMENTS = new Set(
  "script,style,template,noscript,svg,canvas,iframe,object,embed,form,button,input,select,textarea,nav,footer,aside".split(","),
);
const BLOCK_ELEMENTS = new Set(
  "address,article,blockquote,details,dialog,dd,div,dl,dt,fieldset,figcaption,figure,h1,h2,h3,h4,h5,h6,header,hgroup,hr,li,main,ol,p,pre,section,table,ul".split(","),
);
const STRUCTURED_TEXT_TYPES = new Set(["text/markdown", "text/x-markdown", "application/json"]);
const SUPPORTED_CONTENT_TYPES = new Set(["text/html", "text/plain", ...STRUCTURED_TEXT_TYPES]);

export function assertSupportedContentType(contentType: string): string {
  const mime = (contentType.toLowerCase().split(";", 1)[0] ?? "").trim();
  if (!SUPPORTED_CONTENT_TYPES.has(mime)) {
    throw new WebPolicyError("content type", contentType || "missing content type");
  }
  return mime;
}

export function extractDocumentText(contentType: string, body: string): string {
  const mime = assertSupportedContentType(contentType);
  if (STRUCTURED_TEXT_TYPES.has(mime)) return normalizeLineEndings(body);
  if (mime === "text/plain") return normalizeText(body);

  const document = parse(body);
  const html = document.childNodes.find(node => "tagName" in node && node.tagName === "html");
  if (!html || !("childNodes" in html)) return "";
  const page = html.childNodes.find(node => "tagName" in node && node.tagName === "body");
  if (!page) return "";
  return normalizeText(visibleText(page));
}

type Child = DefaultTreeAdapterMap["childNode"];

function visibleText(page: Child): string {
  // Use an explicit stack because page authors control nesting depth.
  const pending: (Child | string)[] = [page];
  const text: string[] = [];
  let inMain = false;
  while (pending.length) {
    const node = pending.pop();
    if (typeof node === "string") {
      text.push(node);
      continue;
    }
    if (!node) break;
    if ("value" in node) text.push(node.value);
    if (!("tagName" in node) || REMOVED_ELEMENTS.has(node.tagName)) continue;

    const tag = node.tagName;
    if (!inMain && (tag === "main" || tag === "article" ||
      node.attrs.some(attr => attr.name === "role" && attr.value === "main"))) {
      // The first main region replaces the body fallback, including pending siblings.
      inMain = true;
      text.length = 0;
      pending.length = 0;
    }
    if (BLOCK_ELEMENTS.has(tag) || tag === "br") text.push("\n");
    if (BLOCK_ELEMENTS.has(tag) || tag === "tr") pending.push("\n");
    if (tag === "td" || tag === "th") pending.push(" ");
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      pending.push(node.childNodes[i]!);
    }
  }
  return text.join("");
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\t \f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
