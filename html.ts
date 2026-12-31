import * as cheerio from "cheerio";
import { WebPolicyError } from "./policy.js";

const REMOVED_ELEMENTS =
  "script,style,template,noscript,svg,canvas,iframe,object,embed,form,button,input,select,textarea,nav,footer,aside";
const BLOCK_ELEMENTS =
  "address,article,blockquote,details,dialog,dd,div,dl,dt,fieldset,figcaption,figure,h1,h2,h3,h4,h5,h6,header,hgroup,hr,li,main,ol,p,pre,section,table,ul";
const STRUCTURED_TEXT_TYPES = new Set(["text/markdown", "text/x-markdown", "application/json"]);
const SUPPORTED_CONTENT_TYPES = new Set(["text/html", "text/plain", ...STRUCTURED_TEXT_TYPES]);

export function assertSupportedContentType(contentType: string): string {
  const mime = contentType.toLowerCase().split(";", 1)[0].trim();
  if (!SUPPORTED_CONTENT_TYPES.has(mime)) {
    throw new WebPolicyError("content type", contentType || "missing content type");
  }
  return mime;
}

export function extractDocumentText(contentType: string, body: string): string {
  const mime = assertSupportedContentType(contentType);
  if (STRUCTURED_TEXT_TYPES.has(mime)) return normalizeLineEndings(body);
  if (mime === "text/plain") return normalizeText(body);

  const $ = cheerio.load(body);
  $(REMOVED_ELEMENTS).remove();

  $("br").replaceWith("\n");
  $("td, th").each((_, elem) => {
    $(elem).after(" ");
  });
  $("tr").each((_, elem) => {
    $(elem).after("\n");
  });

  // Insert newline text nodes around block elements before extraction.
  $(BLOCK_ELEMENTS).each((_, elem) => {
    $(elem).before("\n").after("\n");
  });

  const root = $("main, article, [role=main]").first();
  return normalizeText((root.length ? root : $("body")).text());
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
