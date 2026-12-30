import * as cheerio from "cheerio";
import { WebPolicyError } from "./policy.js";

const REMOVED_ELEMENTS = "script,style,template,noscript,svg,canvas,iframe,object,embed,form,button,input,select,textarea,nav,footer,aside";
const BLOCK_ELEMENTS = "address,article,aside,blockquote,details,dialog,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hgroup,hr,li,main,nav,ol,p,pre,section,table,ul";
const TEXT_CONTENT_TYPES = new Set(["text/plain", "text/markdown", "text/x-markdown", "application/json"]);

export function extractDocumentText(contentType: string, body: string): string {
  const mime = contentType.toLowerCase().split(";", 1)[0].trim();
  if (TEXT_CONTENT_TYPES.has(mime)) return normalizeText(body);
  if (mime !== "text/html") throw new WebPolicyError("content type", contentType || "missing content type");

  const $ = cheerio.load(body);
  $(REMOVED_ELEMENTS).remove();
  
  // Insert newline text nodes around block elements before extraction
  $(BLOCK_ELEMENTS).each((_, elem) => {
    $(elem).before("\n").after("\n");
  });
  
  const root = $("main, article, [role=main]").first();
  return normalizeText((root.length ? root : $("body")).text());
}

function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\t \f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
