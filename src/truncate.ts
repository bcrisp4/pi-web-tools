import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  truncateHead,
} from "@earendil-works/pi-coding-agent";

const TRUNCATION_MARKER = "[output truncated]";

export function truncateToolOutput(output: string) {
  const truncation = truncateHead(output, {
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  });
  if (!truncation.truncated) return truncation;

  const contentLimit = {
    maxBytes: DEFAULT_MAX_BYTES - Buffer.byteLength(TRUNCATION_MARKER, "utf8") - 1,
    maxLines: DEFAULT_MAX_LINES - 1,
  };

  let content: string;
  if (truncation.firstLineExceedsLimit) {
    // truncateHead cannot keep a leading prefix when the first line alone
    // exceeds the byte limit. Truncate that line by hand so the caller still
    // sees the start of the output instead of an empty body.
    const firstLine = output.split("\n", 1)[0] ?? "";
    const prefix = truncateStringToBytes(firstLine, contentLimit.maxBytes);
    content = prefix ? `${prefix}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
  } else {
    const reserved = truncateHead(output, contentLimit);
    if (reserved.firstLineExceedsLimit) {
      // The first line fits the full byte budget but not the smaller
      // budget reserved for the truncation marker. truncateHead() reports
      // this by returning empty content, which would otherwise drop the
      // leading prefix entirely. Truncate the first line by hand instead.
      const firstLine = output.split("\n", 1)[0] ?? "";
      const prefix = truncateStringToBytes(firstLine, contentLimit.maxBytes);
      content = prefix ? `${prefix}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
    } else {
      content = reserved.content ? `${reserved.content}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
    }
  }

  const outputLines = content.split("\n").length;

  return {
    ...truncation,
    content,
    outputLines,
    outputBytes: Buffer.byteLength(content, "utf8"),
  };
}

function truncateStringToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";

  let bytes = 0;
  let end = 0;

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    const charBytes = Buffer.byteLength(char, "utf8");

    if (bytes + charBytes > maxBytes) break;

    bytes += charBytes;
    i += char.length;
    end = i;
  }

  return text.slice(0, end);
}
