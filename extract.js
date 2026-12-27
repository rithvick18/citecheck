import { splitBibliography, listNumber, bibtexFields } from "./bibliography.js";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const SUPPORTED_EXTENSIONS = [".docx", ".pdf", ".txt", ".md", ".bib"];

const PDFJS_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_XML_DEPTH = 512;

const LEGACY_ARXIV_ARCHIVE =
  "(?:astro-ph|cond-mat|gr-qc|hep-ex|hep-lat|hep-ph|hep-th|math-ph|nlin|nucl-ex|nucl-th|physics|quant-ph|q-bio|q-fin|stat|cs|math)";

const COMPOUND_PREFIXES = new Set([
  "self", "well", "long", "short", "high", "low", "large", "small", "real",
  "full", "half", "open", "cross", "single", "double", "peer", "client",
  "server", "fine", "zero", "few", "non", "acid", "two", "three", "four",
  "five", "first", "second", "third", "wide", "hard", "soft", "heavy", "light",
  "dark", "cold", "hot", "warm", "near", "far", "free", "decision", "data",
  "user", "end", "follow", "trade", "built", "cut", "co", "multi",
]);

const SUFFIX_FRAGMENTS = new Set([
  "ly", "er", "ers", "est", "ed", "ing", "ness", "tion", "sion", "ment",
  "ity", "ous", "ive", "al", "ic", "ize", "ise", "ify", "ful", "less",
  "able", "ible", "en", "s", "es", "ple", "ply", "ry", "ty", "ce", "cy",
]);

const MULTI_COMPOUND_STEMS = new Set([
  "modal", "scale", "layer", "step", "task", "class", "label", "agent",
  "omics", "level", "dimensional", "stage", "objective", "lingual",
  "disciplinary", "center", "centre", "site", "year", "user", "party",
  "turn", "view", "channel", "gpu", "cpu", "core", "thread",
]);

const NON_AUTHOR_WORDS = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december", "jan", "feb", "mar", "apr",
  "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "spring", "summer", "fall", "autumn", "winter",
  "table", "tables", "figure", "figures", "fig", "figs", "eq", "eqs",
  "equation", "equations", "section", "sections", "sec", "secs",
  "chapter", "chapters", "ch", "appendix", "appendices", "page", "pages",
  "pp", "vol", "volume", "no", "number", "issue", "part", "box", "scheme",
  "listing", "algorithm", "theorem", "lemma", "corollary", "definition",
  "doi", "arxiv", "isbn", "issn", "http", "https", "url",
  "see", "also", "since", "from", "after", "before", "during", "about",
  "circa", "ca", "between", "through", "until", "within", "without",
  "version", "ver", "updated", "accessed", "retrieved", "modified",
  "copyright", "all", "both", "many", "some", "most", "several", "other",
  "others", "recent", "early", "late", "new", "old", "first", "second",
  "third", "fourth", "last", "next", "previous", "prior", "this", "that",
  "these", "those", "such", "their", "our", "your", "its", "his", "her",
  "we", "they", "he", "she", "it", "in", "on", "at", "by", "for", "of",
  "to", "with", "as", "and", "or", "but", "not", "the", "a", "an", "total",
  "data", "note", "notes", "source", "sources", "adapted", "cited", "here",
  "there", "where", "when", "while", "although", "however", "therefore",
  "thus", "hence", "furthermore", "moreover", "meanwhile", "specifically",
  "respectively", "typically", "generally", "usually", "often", "already",
  "still", "only", "even", "now", "then", "quarter", "fiscal", "year",
  "years", "month", "months", "day", "days", "week", "weeks", "model",
  "study", "studies", "review", "report", "paper", "survey", "analysis",
  "results", "methods", "introduction", "discussion", "conclusion",
  "conclusions", "abstract", "references", "bibliography", "acknowledgments",
  "acknowledgements", "funding", "release", "edition", "series", "revised",
  "draft", "final", "phase", "stage", "round", "cohort", "sample", "group",
  "trial", "grade", "level", "class", "type", "step", "run", "test", "case",
  "item", "line", "row", "column", "panel", "graph", "chart", "map", "plot",
  "slide", "frame", "set", "list", "index", "entry", "record", "file",
]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function getExtension(fileName) {
  const name = String(fileName || "");
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot).toLowerCase();
}

function normalizeKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function compactKey(value) {
  return normalizeKey(value).replace(/\s+/g, "");
}

function trimDoiTrailing(raw) {
  let value = String(raw || "").trim();
  while (/[.,;:!?'"\]]$/.test(value)) {
    value = value.slice(0, -1);
  }
  while (value.endsWith(")")) {
    const opens = (value.match(/\(/g) || []).length;
    const closes = (value.match(/\)/g) || []).length;
    if (closes > opens) value = value.slice(0, -1);
    else break;
  }
  while (/[.,;:!?'"\]]$/.test(value)) {
    value = value.slice(0, -1);
  }
  return value;
}

function extractDoi(text) {
  const match = String(text || "").match(/\b10\.\d{4,9}\/[^\s<>"'\]]+/i);
  return match ? trimDoiTrailing(match[0]) : null;
}

function extractArxivId(text) {
  const str = String(text || "");
  const prefixed = str.match(
    /(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arXiv\s*:\s*)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)(?:\.pdf)?/i
  );
  if (prefixed) return prefixed[1];
  const legacy = str.match(
    new RegExp(`\\b(${LEGACY_ARXIV_ARCHIVE}(?:\\.[A-Z]{2})?\\/\\d{7}(?:v\\d+)?)\\b`, "i")
  );
  return legacy ? legacy[1] : null;
}

function isExternalUrl(url) {
  return /^(?:https?:\/\/|doi:\s*10\.)/i.test(String(url || "").trim());
}

function textAlreadyContainsUrl(text, url) {
  const haystack = String(text || "").toLowerCase();
  const needle = String(url || "").trim().toLowerCase();
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  const doi = extractDoi(needle);
  if (doi && haystack.includes(doi.toLowerCase())) return true;
  const arxiv = extractArxivId(needle);
  if (arxiv && haystack.includes(arxiv.toLowerCase().replace(/v\d+$/i, ""))) return true;
  return false;
}

/**
 * Expand Unicode typographic ligatures (U+FB00–U+FB06) to plain ASCII sequences.
 */
export function expandLigatures(text) {
  return String(text || "").replace(/[\ufb00-\ufb06]/g, glyph => glyph.normalize("NFKC"));
}

function isDoiContinuation(previous, next) {
  const trimmedPrev = previous.trimEnd();
  const trimmedNext = next.trim();
  if (!trimmedPrev || !trimmedNext) return false;
  const tail = trimmedPrev.match(/\b10\.\d{4,9}\/[^\s<>]*$/i)?.[0];
  if (!tail || /[;,]$/.test(tail)) return false;
  if (/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:|10\.\d{4,9}\/|arxiv\s*:)/i.test(trimmedNext)) {
    return false;
  }
  if (/^(?:\[\d+\]|\(\d+\)|\d+[.)])$/.test(trimmedNext)) return false;
  if (!/^[\w.()/:;-]+$/.test(trimmedNext)) return false;
  return /[/-]$/.test(tail) || /[\d_/-]/.test(trimmedNext) || trimmedNext.includes(".");
}

function shouldKeepLineBreakHyphen(prevPrefix, nextWord) {
  if (!prevPrefix || !nextWord) return true;
  // Already hyphenated compound word (e.g. "state-of-\nthe-art") or digits.
  if (prevPrefix.includes("-") || /\d$/.test(prevPrefix) || /^\d/.test(nextWord)) return true;
  // Proper nouns, acronyms, or capitalized second components (e.g. "Smith-\nJones", "Acid-\nBase").
  if (/^\p{Lu}/u.test(nextWord)) return true;
  const left = prevPrefix.toLowerCase();
  const right = nextWord.toLowerCase();
  if (left === "co" && /^author/.test(right)) return true;
  if (left === "in" && /^text/.test(right)) return true;
  if (left === "multi") return MULTI_COMPOUND_STEMS.has(right);
  if (COMPOUND_PREFIXES.has(left) && right.length >= 3 && !SUFFIX_FRAGMENTS.has(right)) {
    return true;
  }
  return false;
}

/**
 * Join wrapped hyphenated words and wrapped DOIs across line breaks without
 * corrupting DOIs, URLs, or common hyphenated compound terms.
 */
export function dehyphenateText(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let current = lines[i];
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      if (!next.trim()) break;
      const trimmedCurrent = current.trimEnd();
      const trimmedNext = next.trimStart();

      // Join wrapped DOI fragments directly, preserving hyphens and slashes.
      if (isDoiContinuation(trimmedCurrent, trimmedNext)) {
        current = trimmedCurrent + trimmedNext;
        i++;
        continue;
      }

      // Always remove soft hyphens broken across a line boundary.
      if (/[\p{L}\p{N}]\u00AD$/u.test(trimmedCurrent) && /^[\p{L}\p{N}]/u.test(trimmedNext)) {
        current = trimmedCurrent.slice(0, -1) + trimmedNext;
        i++;
        continue;
      }

      // Check hyphenated URLs/tokens containing path separators or digits before hyphen.
      const urlWrap = trimmedCurrent.match(/(https?:\/\/\S+|[A-Za-z0-9._-]+\/\S+)-$/);
      if (urlWrap && /^[\w.~:/?#[\]@!$&'()*+,;=%-]+/.test(trimmedNext)) {
        current = trimmedCurrent + trimmedNext;
        i++;
        continue;
      }

      // Match word-break hyphenation where a letter directly precedes '-'.
      const wordWrap = trimmedCurrent.match(/([\p{L}\p{N}-]*[\p{L}\p{N}])-$/u);
      const nextWordMatch = trimmedNext.match(/^([\p{L}\p{N}]+)/u);
      if (wordWrap && nextWordMatch && trimmedCurrent.length >= 2) {
        const prefix = wordWrap[1];
        const nextWord = nextWordMatch[1];
        const base = trimmedCurrent.slice(0, -1);
        if (shouldKeepLineBreakHyphen(prefix, nextWord)) {
          current = trimmedCurrent + trimmedNext;
        } else {
          current = base + trimmedNext;
        }
        i++;
        continue;
      }

      break;
    }
    out.push(current);
  }
  return out.join("\n");
}

function normalizeExtractedText(text) {
  return dehyphenateText(expandLigatures(text)).replace(/\u00a0/g, " ");
}

// ---------------------------------------------------------------------------
// Minimal pure-JS ZIP reader (stored method 0 + deflate-raw method 8)
// ---------------------------------------------------------------------------

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new Error("Could not read this file's binary contents.");
}

function isOle2Header(bytes) {
  return bytes.length >= 8 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
}

function findEocd(bytes, view) {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let pos = bytes.length - 22; pos >= minOffset; pos--) {
    if (view.getUint32(pos, true) !== 0x06054b50) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + 22 + commentLen !== bytes.length) continue;
    const cdSize = view.getUint32(pos + 12, true);
    const cdOffset = view.getUint32(pos + 16, true);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      throw new Error("This .docx file uses an unsupported ZIP64 archive format.");
    }
    if (cdOffset + cdSize <= pos) return pos;
  }
  return -1;
}

function parseZipDirectory(bytes) {
  if (isOle2Header(bytes)) {
    throw new Error("This .docx file appears to be password-protected or encrypted. Remove the password and try again.");
  }
  if (bytes.length < 22) {
    throw new Error("Could not read this .docx file. It may be corrupted or empty.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocd(bytes, view);
  if (eocdOffset < 0) {
    throw new Error("Could not read this .docx file. It may be corrupted or not a valid Word document.");
  }
  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  if (diskNum !== 0 || cdDisk !== 0) {
    throw new Error("Could not read this .docx file. Multi-part archives are not supported.");
  }
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (totalEntries === 0xffff) {
    throw new Error("This .docx file uses an unsupported ZIP64 archive format.");
  }
  const decoder = new TextDecoder("utf-8");
  const entries = new Map();
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdEnd || cursor + 46 > bytes.length) {
      throw new Error("Could not read this .docx file. Its archive index appears corrupted.");
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("Could not read this .docx file. Its archive index appears corrupted.");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > bytes.length) {
      throw new Error("Could not read this .docx file. Its archive index appears truncated.");
    }
    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    const normalizedName = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    entries.set(normalizedName.toLowerCase(), {
      name: normalizedName,
      flags,
      method,
      expectedCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nextCursor;
  }
  return { entries, view, bytes };
}

async function inflateRawWithCap(compressed, remainingBudget) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support reading .docx files locally.");
  }
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > remainingBudget) {
        await reader.cancel().catch(() => {});
        throw new Error("This .docx file expands beyond the safe size limit and could not be read.");
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err.message?.includes("safe size limit")) throw err;
    throw new Error("Could not read this .docx file. Its contents appear corrupted.");
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readZipEntryText(zip, lowerName, budget) {
  const entry = zip.entries.get(lowerName);
  if (!entry) return null;
  if (entry.flags & 0x1) {
    throw new Error("This .docx file is password-protected or encrypted. Remove the password and try again.");
  }
  const { view, bytes } = zip;
  const lh = entry.localHeaderOffset;
  if (lh + 30 > bytes.length || view.getUint32(lh, true) !== 0x04034b50) {
    throw new Error("Could not read this .docx file. An archive entry is corrupted.");
  }
  const nameLen = view.getUint16(lh + 26, true);
  const extraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length || entry.compressedSize < 0) {
    throw new Error("Could not read this .docx file. An archive entry is truncated.");
  }
  if (entry.uncompressedSize > budget.remaining) {
    throw new Error("This .docx file expands beyond the safe size limit and could not be read.");
  }
  const slice = bytes.subarray(dataStart, dataEnd);
  let output;
  if (entry.method === 0) {
    if (slice.byteLength > budget.remaining) {
      throw new Error("This .docx file expands beyond the safe size limit and could not be read.");
    }
    output = slice.slice();
  } else if (entry.method === 8) {
    output = await inflateRawWithCap(slice, budget.remaining);
  } else {
    throw new Error("Could not read this .docx file. It uses an unsupported compression method.");
  }
  if (entry.expectedCrc !== 0 && crc32(output) !== entry.expectedCrc) {
    throw new Error("Could not read this .docx file. An archive entry failed its integrity check.");
  }
  budget.remaining -= output.byteLength;
  return new TextDecoder("utf-8").decode(output);
}

// ---------------------------------------------------------------------------
// Minimal pure-JS XML parser (shared across browser and Node)
// ---------------------------------------------------------------------------

function decodeXmlEntities(text) {
  return String(text || "").replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith("#")) {
      const code = parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function parseXmlAttributes(raw) {
  const attrs = {};
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRe.exec(raw))) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function xmlLocalName(tag) {
  const colon = tag.indexOf(":");
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}

function getAttrByLocalName(attrs, target) {
  for (const [key, val] of Object.entries(attrs)) {
    if (xmlLocalName(key) === target) return val;
  }
  return undefined;
}

function parseXml(xml) {
  const root = { tag: "#root", local: "#root", attrs: {}, children: [] };
  const stack = [root];
  const src = String(xml || "");
  let i = 0;
  const len = src.length;

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      const text = src.slice(i);
      if (text) stack.at(-1).children.push(decodeXmlEntities(text));
      break;
    }
    if (lt > i) {
      stack.at(-1).children.push(decodeXmlEntities(src.slice(i, lt)));
    }
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("Could not read this .docx file. Its XML appears corrupted.");
      i = end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      if (end < 0) throw new Error("Could not read this .docx file. Its XML appears corrupted.");
      stack.at(-1).children.push(src.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2);
      if (end < 0) throw new Error("Could not read this .docx file. Its XML appears corrupted.");
      i = end + 2;
      continue;
    }
    if (src.startsWith("<!", lt)) {
      let depth = 1;
      let j = lt + 2;
      while (j < len && depth > 0) {
        if (src[j] === "<") depth++;
        else if (src[j] === ">") depth--;
        j++;
      }
      i = j;
      continue;
    }
    const gt = findTagEnd(src, lt + 1);
    if (gt < 0) throw new Error("Could not read this .docx file. Its XML appears corrupted.");
    const rawTag = src.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith("/")) {
      const closingName = rawTag.slice(1).trim();
      if (stack.length > 1) {
        if (stack.at(-1).tag === closingName) {
          stack.pop();
        } else {
          // Recover cleanly if an optional/mismatched tag appears.
          let idx = stack.length - 1;
          while (idx > 0 && stack[idx].tag !== closingName) idx--;
          if (idx > 0) stack.length = idx;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const inner = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const wsIdx = inner.search(/\s/);
    const tag = wsIdx < 0 ? inner : inner.slice(0, wsIdx);
    const attrStr = wsIdx < 0 ? "" : inner.slice(wsIdx + 1);
    const node = {
      tag,
      local: xmlLocalName(tag),
      attrs: attrStr ? parseXmlAttributes(attrStr) : {},
      children: [],
    };
    stack.at(-1).children.push(node);
    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH) {
        throw new Error("Could not read this .docx file. Its document structure is too deeply nested.");
      }
      stack.push(node);
    }
  }
  return root;
}

function findTagEnd(src, start) {
  let quote = null;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function parseDocxRels(relsXml) {
  const map = new Map();
  if (!relsXml) return map;
  const root = parseXml(relsXml);
  const visit = node => {
    if (typeof node === "string") return;
    if (node.local === "Relationship") {
      const id = node.attrs.Id;
      const target = node.attrs.Target;
      const targetMode = node.attrs.TargetMode || "";
      if (id && target && isExternalUrl(target)) {
        map.set(id, { target: target.trim(), targetMode });
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return map;
}

function parseHyperlinkFieldInstr(instr) {
  const match = String(instr || "").match(/\bHYPERLINK\s+(?:\\[a-z]\s+(?:"[^"]*"|\S+)\s+)*(?:"([^"]+)"|(\S+))/i);
  if (!match) return null;
  const candidate = (match[1] || match[2] || "").trim();
  return isExternalUrl(candidate) ? candidate : null;
}

function appendHyperlinkTarget(visibleText, target) {
  if (!target || !isExternalUrl(target)) return visibleText;
  if (textAlreadyContainsUrl(visibleText, target)) return visibleText;
  const sep = !visibleText || /\s$/.test(visibleText) ? "" : " ";
  return visibleText + sep + target;
}

function extractParagraphText(pNode, rels) {
  let out = "";
  const fieldStack = [];

  const emit = chunk => {
    if (!chunk) return;
    if (fieldStack.length > 0) {
      const top = fieldStack.at(-1);
      if (top.phase === "display") top.display += chunk;
      else return;
    }
    out += chunk;
  };

  const walk = node => {
    if (typeof node === "string") return;
    const { local, attrs, children } = node;
    if (local === "del" || local === "delText" || local === "moveFrom" || local === "pPr" || local === "rPr") {
      return;
    }
    if (local === "instrText") {
      const content = children.filter(c => typeof c === "string").join("");
      if (fieldStack.length > 0 && fieldStack.at(-1).phase === "instr") {
        fieldStack.at(-1).instr += content;
      }
      return;
    }
    if (local === "fldChar") {
      const type = (getAttrByLocalName(attrs, "fldCharType") || "").toLowerCase();
      if (type === "begin") {
        fieldStack.push({ instr: "", phase: "instr", display: "" });
      } else if (type === "separate" && fieldStack.length > 0) {
        fieldStack.at(-1).phase = "display";
      } else if (type === "end" && fieldStack.length > 0) {
        const frame = fieldStack.pop();
        const url = parseHyperlinkFieldInstr(frame.instr);
        if (url && !textAlreadyContainsUrl(frame.display, url)) {
          emit((!frame.display || /\s$/.test(frame.display) ? "" : " ") + url);
        }
      }
      return;
    }
    if (local === "fldSimple") {
      const instr = getAttrByLocalName(attrs, "instr") || "";
      const url = parseHyperlinkFieldInstr(instr);
      const startLen = out.length;
      for (const child of children) walk(child);
      const display = out.slice(startLen);
      if (url && !textAlreadyContainsUrl(display, url)) {
        emit((!display || /\s$/.test(display) ? "" : " ") + url);
      }
      return;
    }
    if (local === "hyperlink") {
      const relId = getAttrByLocalName(attrs, "id");
      const target = relId ? rels.get(relId)?.target : null;
      const startLen = out.length;
      for (const child of children) walk(child);
      const display = out.slice(startLen);
      if (target && !textAlreadyContainsUrl(display, target)) {
        emit((!display || /\s$/.test(display) ? "" : " ") + target);
      }
      return;
    }
    if (local === "t") {
      for (const child of children) {
        if (typeof child === "string") emit(child);
      }
      return;
    }
    if (local === "tab") {
      emit("\t");
      return;
    }
    if (local === "br" || local === "cr") {
      emit("\n");
      return;
    }
    if (local === "noBreakHyphen") {
      emit("-");
      return;
    }
    if (local === "softHyphen") {
      emit("\u00ad");
      return;
    }
    for (const child of children) walk(child);
  };

  walk(pNode);
  return out;
}

function extractParagraphsFromXml(xml, rels, { skipNoteSeparators = false } = {}) {
  const root = parseXml(xml);
  const paragraphs = [];
  const walk = node => {
    if (typeof node === "string") return;
    if (skipNoteSeparators && (node.local === "footnote" || node.local === "endnote")) {
      const noteType = (getAttrByLocalName(node.attrs, "type") || "").toLowerCase();
      if (noteType === "separator" || noteType === "continuationseparator" || noteType === "continuationnotice") {
        return;
      }
    }
    if (node.local === "p") {
      paragraphs.push(extractParagraphText(node, rels));
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return paragraphs;
}

/**
 * Extract plain text (preserving external hyperlink URLs, paragraphs, tabs,
 * and line breaks) from a Word `.docx` ArrayBuffer or Uint8Array.
 */
export async function extractDocxBytes(arrayBuffer) {
  const bytes = toUint8Array(arrayBuffer);
  const zip = parseZipDirectory(bytes);
  const budget = { remaining: MAX_DECOMPRESSED_BYTES };

  const docXml = await readZipEntryText(zip, "word/document.xml", budget);
  if (!docXml) {
    throw new Error("This file does not appear to be a valid Word (.docx) document.");
  }
  const relsXml = await readZipEntryText(zip, "word/_rels/document.xml.rels", budget);
  const rels = parseDocxRels(relsXml);
  const bodyParagraphs = extractParagraphsFromXml(docXml, rels);

  const extraSections = [];
  for (const noteKind of ["footnotes", "endnotes"]) {
    const noteXml = await readZipEntryText(zip, `word/${noteKind}.xml`, budget);
    if (!noteXml) continue;
    const noteRelsXml = await readZipEntryText(zip, `word/_rels/${noteKind}.xml.rels`, budget);
    const noteRels = parseDocxRels(noteRelsXml);
    const noteParagraphs = extractParagraphsFromXml(noteXml, noteRels, { skipNoteSeparators: true })
      .map(line => line.trim())
      .filter(Boolean);
    if (noteParagraphs.length > 0) {
      extraSections.push("Notes\n" + noteParagraphs.join("\n"));
    }
  }

  let full = bodyParagraphs.join("\n");
  if (extraSections.length > 0) {
    full = full.trimEnd() + "\n\n" + extraSections.join("\n\n");
  }
  return normalizeExtractedText(full).trim();
}

// ---------------------------------------------------------------------------
// PDF extraction + column-aware reading order
// ---------------------------------------------------------------------------

function itemMetrics(item) {
  const x0 = Number(item?.transform?.[4] ?? 0);
  const y = Number(item?.transform?.[5] ?? 0);
  const rawH = Math.abs(Number(item?.height || item?.transform?.[3] || item?.transform?.[0] || 10));
  const h = rawH > 0 ? rawH : 10;
  const w = Math.max(0, Number(item?.width ?? 0));
  return { item, str: String(item?.str ?? ""), x0, x1: x0 + w, y, h, w };
}

function median(values, fallback = 10) {
  if (!values.length) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function groupMetricsIntoRows(metrics, yTolerance) {
  const sorted = [...metrics].sort((a, b) => (b.y - a.y) || (a.x0 - b.x0));
  const rows = [];
  for (const m of sorted) {
    const last = rows.at(-1);
    if (last && Math.abs(m.y - last.y) <= yTolerance) {
      last.items.push(m);
      last.y = (last.y * (last.items.length - 1) + m.y) / last.items.length;
      last.minX = Math.min(last.minX, m.x0);
      last.maxX = Math.max(last.maxX, m.x1);
      last.maxH = Math.max(last.maxH, m.h);
    } else {
      rows.push({ y: m.y, minX: m.x0, maxX: m.x1, maxH: m.h, items: [m] });
    }
  }
  for (const row of rows) {
    row.items.sort((a, b) => a.x0 - b.x0);
  }
  return rows;
}

function rowCrossesSplit(row, splitX, margin) {
  const leftEdge = splitX - margin;
  const rightEdge = splitX + margin;
  for (const m of row.items) {
    if (m.x0 < leftEdge && m.x1 > rightEdge) return true;
  }
  // Also treat a dense single-column line of separate word tokens spanning across the split as crossing.
  let hasLeft = false;
  let hasRight = false;
  let maxGapNearCenter = 0;
  for (let i = 0; i < row.items.length; i++) {
    const m = row.items[i];
    if (m.x1 <= rightEdge) hasLeft = true;
    if (m.x0 >= leftEdge) hasRight = true;
    if (i > 0) {
      const prev = row.items[i - 1];
      if (prev.x1 <= rightEdge && m.x0 >= leftEdge) {
        maxGapNearCenter = Math.max(maxGapNearCenter, m.x0 - prev.x1);
      }
    }
  }
  if (hasLeft && hasRight && maxGapNearCenter < margin * 1.4) return true;
  return false;
}

function findColumnSplit(rows, width) {
  if (rows.length < 3 || width <= 0) return null;
  const margin = Math.max(4, width * 0.012);
  let best = null;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const splitX = width * (0.42 + (0.16 * i) / steps);
    const dualIndices = [];
    const crossingIndices = [];
    let leftItems = 0;
    let rightItems = 0;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const crosses = rowCrossesSplit(row, splitX, margin);
      if (crosses) {
        crossingIndices.push(r);
        continue;
      }
      let l = 0;
      let rt = 0;
      for (const m of row.items) {
        if (m.x1 <= splitX + margin) l++;
        else if (m.x0 >= splitX - margin) rt++;
      }
      if (l > 0 && rt > 0) {
        dualIndices.push(r);
        leftItems += l;
        rightItems += rt;
      }
    }
    if (dualIndices.length < 2 || leftItems < 2 || rightItems < 2) continue;
    const firstDual = dualIndices[0];
    const lastDual = dualIndices.at(-1);
    const bodyCrossing = crossingIndices.filter(r => r > firstDual && r < lastDual).length;
    if (bodyCrossing > dualIndices.length * 0.35) continue;
    const score = dualIndices.length * 3 - bodyCrossing * 4 - Math.abs(splitX - width * 0.5) * 0.01;
    if (!best || score > best.score) {
      best = { splitX, margin, score, dualCount: dualIndices.length, bodyCrossing };
    }
  }
  return best;
}

function rowText(row) {
  return row.items.map(m => m.str).join(" ").replace(/\s+/g, " ").trim();
}

function isSectionBreakHeadingText(text) {
  return Boolean(matchReferencesHeading(text) || matchStopHeading(text, { markdownLevel: 0 }));
}

function orderPdfPageLines(items, pageWidth = 0) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const metrics = items
    .map(itemMetrics)
    .filter(m => m.str.trim().length > 0);
  if (metrics.length === 0) return [];

  const inferredWidth = pageWidth > 0
    ? pageWidth
    : Math.max(...metrics.map(m => m.x1), 1);
  const medH = median(metrics.map(m => m.h), 10);
  const yTol = Math.max(2, medH * 0.45);
  const rows = groupMetricsIntoRows(metrics, yTol);
  const split = findColumnSplit(rows, inferredWidth);

  if (!split) {
    return rows.map(r => r.items);
  }

  const rowMeta = rows.map(row => {
    const crosses = rowCrossesSplit(row, split.splitX, split.margin);
    let hasLeft = false;
    let hasRight = false;
    for (const m of row.items) {
      if ((m.x0 + m.x1) / 2 <= split.splitX) hasLeft = true;
      else hasRight = true;
    }
    return {
      crosses,
      hasLeft,
      hasRight,
      isDual: !crosses && hasLeft && hasRight,
      isLone: !crosses && (hasLeft !== hasRight),
      text: rowText(row),
    };
  });

  const lineSteps = [];
  for (let i = 1; i < rows.length; i++) {
    const dy = rows[i - 1].y - rows[i].y;
    if (dy > yTol && dy < medH * 3.5) lineSteps.push(dy);
  }
  const typicalLineStep = median(lineSteps, medH * 1.4);

  const hasContinuousOppositeColumn = i => {
    const checkRight = rowMeta[i].hasLeft;
    let prevOpp = -1;
    let nextOpp = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (rowMeta[k].crosses) break;
      if (checkRight ? rowMeta[k].hasRight : rowMeta[k].hasLeft) {
        prevOpp = k;
        break;
      }
    }
    for (let k = i + 1; k < rows.length; k++) {
      if (rowMeta[k].crosses) break;
      if (checkRight ? rowMeta[k].hasRight : rowMeta[k].hasLeft) {
        nextOpp = k;
        break;
      }
    }
    if (prevOpp < 0 || nextOpp < 0) return false;
    return (rows[prevOpp].y - rows[nextOpp].y) <= typicalLineStep * 2.6;
  };

  const hasOppositeBandGap = i => {
    const checkRight = rowMeta[i].hasLeft;
    const prevSameY = i > 0 ? rows[i - 1].y : Infinity;
    const gapAbove = i > 0 ? prevSameY - rows[i].y : Infinity;
    const hasHeadingStyle = rows[i].maxH >= medH * 1.12 || isSectionBreakHeadingText(rowMeta[i].text);
    const hasGapAbove = gapAbove >= typicalLineStep * 1.8;
    const nextIsCross = i + 1 < rows.length && rowMeta[i + 1].crosses;
    const nextIsDual = i + 1 < rows.length && rowMeta[i + 1].isDual;
    const prevIsCross = i > 0 && rowMeta[i - 1].crosses;
    const isBandHeading = isSectionBreakHeadingText(rowMeta[i].text);

    if (hasContinuousOppositeColumn(i)) return false;

    // Lone full-width-style heading or section break separating bands.
    if (isBandHeading && (hasGapAbove || rows[i].maxH >= medH * 1.12 || prevIsCross || nextIsCross || nextIsDual || i === 0)) {
      return true;
    }
    // Lone line with heading font or large vertical break immediately before a crossing row or dual band.
    if (hasHeadingStyle && (hasGapAbove || prevIsCross || i === 0) && (nextIsCross || nextIsDual)) {
      return true;
    }
    // Lone line with a clear vertical break above a dual-column band.
    if (hasGapAbove && nextIsDual && checkRight) {
      return true;
    }
    return false;
  };

  // Segment consecutive rows into full-width bands and two-column bands.
  const orderedLines = [];
  let columnBuffer = [];
  const flushColumnBuffer = () => {
    if (!columnBuffer.length) return;
    const left = [];
    const right = [];
    for (const row of columnBuffer) {
      const l = [];
      const r = [];
      for (const m of row.items) {
        if ((m.x0 + m.x1) / 2 <= split.splitX) l.push(m);
        else r.push(m);
      }
      if (l.length) left.push(l);
      if (r.length) right.push(r);
    }
    orderedLines.push(...left, ...right);
    columnBuffer = [];
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const meta = rowMeta[i];
    if (meta.crosses || (meta.isLone && hasOppositeBandGap(i))) {
      flushColumnBuffer();
      orderedLines.push(row.items);
    } else {
      columnBuffer.push(row);
    }
  }
  flushColumnBuffer();
  return orderedLines;
}

/**
 * Reorder PDF.js text items into best-effort reading order, supporting
 * single-column pages and two-column pages with full-width headers/footers.
 */
export function orderPdfPageItems(items, pageWidth = 0) {
  return orderPdfPageLines(items, pageWidth).flatMap(line => line.map(m => m.item));
}

function buildLinesFromGroupedMetrics(groupedLines) {
  const lines = [];
  for (const metrics of groupedLines) {
    if (!metrics.length) continue;
    const first = metrics[0];
    const line = {
      text: first.str,
      y: first.y,
      minY: first.y - first.h * 0.3,
      maxY: first.y + first.h,
      minX: first.x0,
      maxX: first.x1,
      lastX0: first.x0,
      lastX1: first.x1,
      lastH: first.h,
    };
    for (let i = 1; i < metrics.length; i++) {
      const m = metrics[i];
      const gap = m.x0 - line.lastX1;
      const needsSpace = gap > Math.max(1.2, line.lastH * 0.14) &&
        !/\s$/.test(line.text) &&
        !/^\s/.test(m.str);
      line.text += (needsSpace ? " " : "") + m.str;
      line.minY = Math.min(line.minY, m.y - m.h * 0.3);
      line.maxY = Math.max(line.maxY, m.y + m.h);
      line.minX = Math.min(line.minX, m.x0);
      line.maxX = Math.max(line.maxX, m.x1);
      line.lastX0 = m.x0;
      line.lastX1 = m.x1;
      line.lastH = m.h;
    }
    lines.push(line);
  }
  return lines;
}

function attachPdfLinksToLines(lines, annotations) {
  if (!Array.isArray(annotations) || annotations.length === 0) return;
  const pageText = lines.map(l => l.text).join("\n");
  const extraUnmatched = [];
  for (const ann of annotations) {
    const rawUrl = ann?.url || ann?.unsafeUrl;
    if (!rawUrl || !isExternalUrl(rawUrl)) continue;
    const url = String(rawUrl).trim();
    const rect = Array.isArray(ann?.rect) && ann.rect.length === 4 ? ann.rect : null;
    if (rect) {
      const rx0 = Math.min(rect[0], rect[2]);
      const rx1 = Math.max(rect[0], rect[2]);
      const ry0 = Math.min(rect[1], rect[3]);
      const ry1 = Math.max(rect[1], rect[3]);
      const midY = (ry0 + ry1) / 2;
      let targetLine = null;
      let bestScore = Infinity;
      for (const line of lines) {
        const yOverlap = Math.min(line.maxY, ry1) - Math.max(line.minY, ry0);
        const yClose = midY >= line.minY - 4 && midY <= line.maxY + 4;
        if (yOverlap <= 0 && !yClose) continue;
        const xOverlap = Math.min(line.maxX, rx1) - Math.max(line.minX, rx0);
        if (xOverlap < -12) continue;
        const score = Math.abs(midY - line.y);
        if (score < bestScore) {
          bestScore = score;
          targetLine = line;
        }
      }
      if (targetLine) {
        targetLine.text = appendHyperlinkTarget(targetLine.text, url);
        continue;
      }
    }
    if ((extractDoi(url) || extractArxivId(url)) && !textAlreadyContainsUrl(pageText, url)) {
      if (!extraUnmatched.some(existing => textAlreadyContainsUrl(existing, url))) {
        extraUnmatched.push(url);
      }
    }
  }
  for (const url of extraUnmatched) {
    lines.push({ text: url, y: 0, minY: 0, maxY: 0, minX: 0, maxX: 0, lastH: 10 });
  }
}

function hasPdfHeader(bytes) {
  const limit = Math.min(bytes.length, 1024);
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, limit));
  return header.includes("%PDF-");
}

function mapPdfError(err) {
  const name = err?.name || "";
  const msg = String(err?.message || "").toLowerCase();
  if (name === "PasswordException" || msg.includes("password") || msg.includes("encrypted")) {
    return new Error("This PDF is password-protected or encrypted. Remove the password and try again.");
  }
  return new Error("Could not read this .pdf file. It may be corrupted or use an unsupported format.");
}

/**
 * Extract plain text (column-aware, ligature-expanded, de-hyphenated, and with
 * link-annotation URLs preserved) from a PDF ArrayBuffer or Uint8Array.
 * Pass `options.pdfjs` to inject a pdf.js-compatible implementation in tests.
 */
export async function extractPdfBytes(arrayBuffer, options = {}) {
  const bytes = toUint8Array(arrayBuffer);
  if (bytes.length < 8 || !hasPdfHeader(bytes)) {
    throw new Error("Could not read this .pdf file. It does not appear to be a valid PDF document.");
  }

  let pdfjs = options.pdfjs;
  if (!pdfjs) {
    try {
      pdfjs = await import(PDFJS_URL);
      if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      }
    } catch {
      throw new Error("Could not load the PDF reader (pdf.js). Check your connection or paste the references directly.");
    }
  }

  let loadingTask;
  let pdf;
  try {
    loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
    pdf = await loadingTask.promise;
    const pageTexts = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport ? page.getViewport({ scale: 1 }) : { width: 0 };
      const content = await page.getTextContent();
      const groupedLines = orderPdfPageLines(content?.items || [], viewport?.width || 0);
      const lines = buildLinesFromGroupedMetrics(groupedLines);
      let annotations = [];
      if (typeof page.getAnnotations === "function") {
        try {
          annotations = await page.getAnnotations();
        } catch {
          annotations = [];
        }
      }
      attachPdfLinksToLines(lines, annotations);
      if (lines.length === 0) continue;

      const medLineH = median(lines.map(l => l.lastH || 10), 10);
      let pageText = "";
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].text.trimEnd();
        if (!line.trim()) continue;
        if (i > 0 && pageText) {
          const prev = lines[i - 1];
          const dy = prev.y - lines[i].y;
          // Insert a blank line on notable vertical gaps (paragraph/section breaks).
          const isGap = dy > medLineH * 1.9 && dy < 400;
          pageText += isGap ? "\n\n" : "\n";
        }
        pageText += line;
      }
      if (pageText.trim()) pageTexts.push(pageText.trim());
    }
    return normalizeExtractedText(pageTexts.join("\n\n")).trim();
  } catch (err) {
    throw mapPdfError(err);
  } finally {
    try {
      await pdf?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      await loadingTask?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

// ---------------------------------------------------------------------------
// Reference section detection + fallback DOI/arXiv scanning
// ---------------------------------------------------------------------------

const REF_HEADING_PHRASE =
  "(?:references\\s+(?:and|&)\\s+notes|references|reference\\s+list|selected\\s+bibliography|annotated\\s+bibliography|bibliography|works\\s+cited|literature\\s+cited|cited\\s+literature|sources\\s+cited)";

const STOP_HEADING_PHRASE =
  "(?:appendix(?:\\s+[a-z0-9]+)?(?:\\s*[:—–-]\\s*[^\\d]{1,35})?|appendices|supplementary(?:\\s+(?:information|materials?|data|files?|notes|methods?|figures?|tables?))?|supporting\\s+information|acknowledg(?:e)?ments?|author\\s+contributions?|funding(?:\\s+(?:sources?|information|statement))?|conflicts?\\s+of\\s+interest|competing\\s+interests?|declaration\\s+of(?:\\s+competing)?\\s+interests?|declarations|data\\s+availability(?:\\s+statement)?|code\\s+availability|availability\\s+of\\s+data(?:\\s+and\\s+materials)?|ethics(?:\\s+(?:statement|approval|declarations?))?|ethical\\s+approval|figure\\s+captions?|figure\\s+legends?|table\\s+captions?|list\\s+of\\s+figures|list\\s+of\\s+tables|tables|figures|notes|footnotes|endnotes|glossary|index|vita|about\\s+the\\s+authors?|biograph(?:y|ies)|publisher'?s\\s+note|correspondence|keywords)";

const HEADING_NUMBER_PREFIX = "(?:(?:\\d+(?:\\.\\d+)*|[IVXLCDM]{1,6}|[ivxlcdm]{1,6}|[A-Z])[.)]\\s+|\\d+\\s+)";

function parseHeadingDecorations(rawLine) {
  let line = String(rawLine || "").trim();
  if (!line) return null;
  let markdownLevel = 0;
  const mdMatch = line.match(/^(#{1,6})\s+(.+)$/);
  if (mdMatch) {
    markdownLevel = mdMatch[1].length;
    line = mdMatch[2].trim();
  }
  // Strip trailing markdown hashes (`## References ##`).
  line = line.replace(/\s+#{1,6}\s*$/, "").trim();
  // Reject TOC lines with dot leaders or trailing page numbers.
  if (/\.{3,}\s*\d+\s*$/.test(line) || /\t+\d+\s*$/.test(line) || /\s{2,}\d+\s*$/.test(line)) {
    return null;
  }
  // Strip symmetric markdown emphasis (`**References**`, `__References__`, `*References*`).
  let prev;
  do {
    prev = line;
    line = line.replace(/^(\*\*|__|\*|_)([\s\S]+?)\1$/, "$2").trim();
  } while (line !== prev);
  // Allow optional trailing colon only when nothing follows it.
  line = line.replace(/\s*:\s*$/, "").trim();
  return { text: line, markdownLevel };
}

function matchReferencesHeading(rawLine) {
  const parsed = parseHeadingDecorations(rawLine);
  if (!parsed || parsed.text.length > 80) return null;
  const re = new RegExp(`^(?:${HEADING_NUMBER_PREFIX})?${REF_HEADING_PHRASE}$`, "i");
  if (!re.test(parsed.text)) return null;
  const numbered = new RegExp(`^${HEADING_NUMBER_PREFIX}`, "i").test(parsed.text);
  return { markdownLevel: parsed.markdownLevel, numbered, text: parsed.text };
}

function matchStopHeading(rawLine, refHeading) {
  const parsed = parseHeadingDecorations(rawLine);
  if (!parsed || !parsed.text || parsed.text.length > 65) return false;
  if (listNumber.test(rawLine) && !new RegExp(`^\\d+[.)]\\s+${STOP_HEADING_PHRASE}$`, "i").test(parsed.text)) {
    return false;
  }
  // Never mistake a bibliographic entry for a section heading.
  if (/\b(?:18|19|20)\d{2}\b/.test(parsed.text) || /10\.\d{4,9}\/|arxiv\s*:|https?:\/\//i.test(parsed.text)) {
    return false;
  }
  if (/\.\s*$/.test(parsed.text)) return false;

  const stopRe = new RegExp(`^(?:${HEADING_NUMBER_PREFIX})?${STOP_HEADING_PHRASE}$`, "i");
  if (stopRe.test(parsed.text)) return true;

  // Same- or higher-level markdown heading stops the section cleanly.
  if (refHeading.markdownLevel > 0 && parsed.markdownLevel > 0 && parsed.markdownLevel <= refHeading.markdownLevel) {
    return true;
  }
  return false;
}

function scoreReferenceBlock(lines) {
  let score = 0;
  let tocSignals = 0;
  const sample = lines.filter(l => l.trim()).slice(0, 20);
  if (!sample.length) return -1;
  for (const line of sample) {
    const t = line.trim();
    if (/\.{3,}\s*\d+\s*$/.test(t) || /\t+\d+\s*$/.test(t) || /^[A-Z][\w\s&'-]{1,35}\s{2,}\d{1,4}\s*$/.test(t)) {
      tocSignals++;
    }
    if (listNumber.test(t)) score += 2;
    if (/\b(?:18|19|20)\d{2}[a-z]?\b/.test(t)) score += 2;
    if (/10\.\d{4,9}\/|arxiv\s*:|https?:\/\/(?:dx\.)?doi\.org\//i.test(t)) score += 3;
    if (/^\s*@[a-z]+\s*[{(]/i.test(t)) score += 3;
    if (/^\p{Lu}[\p{L}'’-]+,\s*\p{Lu}\./u.test(t)) score += 2;
  }
  if (tocSignals > 0 && tocSignals >= sample.length / 2) return -1;
  return score;
}

function looksLikeReferenceStart(line) {
  const t = line.trim();
  if (!t) return false;
  if (listNumber.test(t)) return true;
  if (/^\s*@[a-z]+\s*[{(]/i.test(t)) return true;
  if (/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.\d{4,9}\/|^(?:arxiv\s*:|https?:\/\/arxiv\.org\/)/i.test(t)) {
    return false;
  }
  // Author, I. / Author, Firstname / Author et al. / Author (Year) / Org (Year)
  if (/^(?:[\p{L}'’-]+,\s*(?:\p{Lu}\.|[\p{Lu}][\p{L}'’-]+))/u.test(t)) return true;
  if (/^\p{Lu}[\p{L}'’.-]+(?:\s+(?:and|&)\s+\p{Lu}[\p{L}'’.-]+|\s+et\s+al\.?)?\s*\((?:18|19|20)\d{2}[a-z]?\)/u.test(t)) {
    return true;
  }
  if (/^\p{Lu}[\p{L}'’.-]+(?:\s+[\p{L}'’.-]+){0,4}\s*\((?:18|19|20)\d{2}[a-z]?\)/u.test(t)) {
    return true;
  }
  return false;
}

function endsLikeCompleteReference(line) {
  const t = line.trim();
  if (!t) return true;
  if (/10\.\d{4,9}\/[^\s<>]*$/i.test(t)) return true;
  if (/arxiv\s*:\s*\S+$/i.test(t) || /https?:\/\/\S+$/i.test(t)) return true;
  if (/[.)"”’]$/.test(t) && /\b(?:18|19|20)\d{2}[a-z]?\b/.test(t)) return true;
  return false;
}

function normalizeReferencesBlock(rawLines) {
  const joined = rawLines.join("\n").trim();
  if (!joined) return "";
  // Preserve BibTeX blocks verbatim so brace grouping stays exact.
  if (/^\s*@[a-z]+\s*[{(]/im.test(joined)) return joined;

  // If the block already uses blank lines between entries, unwrap soft wraps inside each block.
  const hasBlankLines = /\n\s*\n/.test(joined);
  if (hasBlankLines) {
    const blocks = joined.split(/\n\s*\n+/).map(b => b.trim()).filter(Boolean);
    const cleanedBlocks = [];
    for (const block of blocks) {
      const lines = block.split("\n").map(l => l.trim()).filter(Boolean);
      const listStarts = lines.filter(l => listNumber.test(l)).length;
      if (listStarts >= 2) {
        cleanedBlocks.push(normalizeTightRefLines(lines));
      } else {
        cleanedBlocks.push(joinWrappedEntryLines(lines));
      }
    }
    return cleanedBlocks.join("\n\n");
  }

  return normalizeTightRefLines(rawLines.map(l => l.trim()).filter(Boolean));
}

function joinWrappedEntryLines(lines) {
  if (!lines.length) return "";
  let acc = lines[0];
  for (let i = 1; i < lines.length; i++) {
    const next = lines[i];
    if (isDoiContinuation(acc, next)) {
      acc = acc.trimEnd() + next;
    } else if (/^https?:\/\/|^doi\s*:|^arxiv\s*:/i.test(next) && !/10\.\d{4,9}\/|arxiv\s*:/i.test(acc)) {
      acc += " " + next;
    } else if (looksLikeReferenceStart(next) && endsLikeCompleteReference(acc)) {
      acc += "\n" + next;
    } else {
      acc += " " + next;
    }
  }
  return acc;
}

function normalizeTightRefLines(lines) {
  if (!lines.length) return "";
  const entries = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const next = lines[i];
    const current = entries.at(-1);
    const bareId = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.\d{4,9}\/|^(?:arxiv\s*:|https?:\/\/arxiv\.org\/)/i.test(next);
    const currentHasId = /10\.\d{4,9}\/|arxiv\s*:/i.test(current);

    if (isDoiContinuation(current, next)) {
      entries[entries.length - 1] = current.trimEnd() + next;
      continue;
    }
    if (listNumber.test(next)) {
      entries.push(next);
      continue;
    }
    if (bareId) {
      if (currentHasId) entries.push(next);
      else entries[entries.length - 1] = current + " " + next;
      continue;
    }
    if (looksLikeReferenceStart(next) && (endsLikeCompleteReference(current) || /\b(?:18|19|20)\d{2}[a-z]?\b/.test(current))) {
      // Avoid splitting a wrapped line whose start just happens to be "Author (Year)"? No, that's a new ref.
      // Only guard numbered refs when continuation has no year.
      if (listNumber.test(current) && !/\b(?:18|19|20)\d{2}\b/.test(next)) {
        entries[entries.length - 1] = current + " " + next;
      } else {
        entries.push(next);
      }
      continue;
    }
    entries[entries.length - 1] = current + " " + next;
  }
  return entries.join("\n\n");
}

function scanFallbackIds(text) {
  const results = [];
  const seen = new Set();
  const normalized = dehyphenateText(expandLigatures(text));

  const add = (key, display) => {
    const normKey = key.toLowerCase();
    if (seen.has(normKey)) return;
    seen.add(normKey);
    results.push(display);
  };

  // Preserve document order across DOIs and arXiv IDs.
  const combinedRe = new RegExp(
    `(?:https?:\\/\\/(?:dx\\.)?doi\\.org\\/|doi\\s*:\\s*)?(10\\.\\d{4,9}\\/[^\\s<>"'\\]]+)` +
    `|(?:https?:\\/\\/arxiv\\.org\\/(?:abs|pdf)\\/|arXiv\\s*:\\s*)(\\d{4}\\.\\d{4,5}(?:v\\d+)?|[a-z-]+(?:\\.[A-Z]{2})?\\/\\d{7}(?:v\\d+)?)(?:\\.pdf)?` +
    `|\\b(${LEGACY_ARXIV_ARCHIVE}(?:\\.[A-Z]{2})?\\/\\d{7}(?:v\\d+)?)\\b`,
    "gi"
  );
  let match;
  while ((match = combinedRe.exec(normalized))) {
    if (match[1]) {
      const doi = trimDoiTrailing(match[1]);
      if (doi.includes("/")) add("doi:" + doi, "doi:" + doi);
    } else {
      const arxiv = match[2] || match[3];
      if (arxiv) {
        const base = arxiv.replace(/v\d+$/i, "");
        add("arxiv:" + base, "arXiv:" + arxiv);
      }
    }
  }
  return results;
}

/**
 * Detect the References / Bibliography / Works Cited section in extracted text,
 * falling back to whole-document DOI/arXiv scanning when no heading is found.
 */
export function detectReferencesSection(fullText, ext = ".txt") {
  const cleanText = String(fullText || "").replace(/\r\n?/g, "\n");
  const lowerExt = String(ext || "").toLowerCase();

  if (lowerExt === ".bib") {
    const referencesText = cleanText.trim();
    const references = splitBibliography(referencesText);
    if (references.length > 0) {
      return {
        bodyText: "",
        referencesText,
        references,
        detectionMode: "bib",
        warning: null,
      };
    }
    return {
      bodyText: "",
      referencesText: "",
      references: [],
      detectionMode: "none",
      warning: "No BibTeX entries were found in this file. You can paste references directly below.",
    };
  }

  const lines = cleanText.split("\n");
  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const heading = matchReferencesHeading(lines[i]);
    if (!heading) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (matchStopHeading(lines[j], heading)) {
        end = j;
        break;
      }
    }
    const sectionLines = lines.slice(i + 1, end);
    const score = scoreReferenceBlock(sectionLines);
    candidates.push({ start: i, end, heading, sectionLines, score });
  }

  const viable = candidates.filter(c => c.score >= 2);
  const chosen = viable.length > 0
    ? viable.at(-1)
    : candidates.length > 0
      ? candidates.at(-1)
      : null;

  if (chosen && chosen.score >= 0) {
    const bodyText = lines.slice(0, chosen.start).join("\n").trim();
    const referencesText = normalizeReferencesBlock(chosen.sectionLines);
    const references = splitBibliography(referencesText);
    if (references.length > 0) {
      return {
        bodyText,
        referencesText,
        references,
        detectionMode: "heading",
        warning: null,
      };
    }
    // Heading existed, but section had no extractable reference entries.
    return {
      bodyText,
      referencesText: "",
      references: [],
      detectionMode: "none",
      warning: `Found a "${chosen.heading.text}" heading, but no reference entries could be extracted. You can paste them directly below.`,
    };
  }

  const fallbackIds = scanFallbackIds(cleanText);
  if (fallbackIds.length > 0) {
    // Double blank-line separation ensures bibliography.js never glues adjacent `doi:` lines.
    const referencesText = fallbackIds.join("\n\n");
    const references = splitBibliography(referencesText);
    const noun = references.length === 1 ? "identifier" : "identifiers";
    return {
      bodyText: "",
      referencesText,
      references,
      detectionMode: "fallback-ids",
      warning: `No References, Bibliography, or Works Cited heading was found. CiteCheck scanned the whole document and extracted ${references.length} DOI/arXiv ${noun} instead — review the extracted list before checking.`,
    };
  }

  return {
    bodyText: "",
    referencesText: "",
    references: [],
    detectionMode: "none",
    warning: "No References, Bibliography, or Works Cited section and no DOI or arXiv identifiers were found in this document. You can paste references directly below.",
  };
}

// ---------------------------------------------------------------------------
// Conservative in-text citation cross-check
// ---------------------------------------------------------------------------

function extractRefNumber(raw) {
  const match = String(raw || "").match(/^\s*(?:\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})[.)])\s+/);
  if (!match) return null;
  const num = Number(match[1] || match[2] || match[3]);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

function extractSurnameFromAuthorChunk(chunk) {
  let clean = String(chunk || "")
    .replace(/\s+et\s+al\.?$/i, "")
    .replace(/[{}]/g, "")
    .trim();
  if (!clean) return null;
  if (clean.includes(",")) {
    return clean.split(",")[0].trim();
  }
  const tokens = clean.match(/[\p{L}'’-]+/gu) || [];
  if (!tokens.length) return null;
  // Trailing single-letter initials mean the first token is likely the surname.
  if (tokens.length > 1 && tokens.at(-1).length === 1) return tokens[0];
  return tokens.at(-1);
}

function parseReferenceEntryForCrossCheck(raw, index) {
  const labelNumber = extractRefNumber(raw);
  const bib = bibtexFields(raw);
  let year = null;
  let yearSuffix = "";
  let beforeYear = "";
  let authorsRaw = [];
  let displayAuthor = "";

  if (bib) {
    const yearMatch = String(bib.year || "").match(/\b((?:18|19|20)\d{2})([a-z]?)\b/i);
    if (yearMatch) {
      year = Number(yearMatch[1]);
      yearSuffix = yearMatch[2].toLowerCase();
    }
    if (bib.author) {
      authorsRaw = bib.author.split(/\s+and\s+/i).map(a => a.trim()).filter(Boolean);
      beforeYear = bib.author;
    }
  } else {
    const stripped = String(raw || "")
      .replace(listNumber, "")
      .replace(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.\d{4,9}\/\S+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const yearMatch = stripped.match(/\(?\b((?:18|19|20)\d{2})([a-z]?)\b\)?/i);
    if (yearMatch) {
      year = Number(yearMatch[1]);
      yearSuffix = yearMatch[2].toLowerCase();
      beforeYear = stripped.slice(0, yearMatch.index).trim().replace(/[\s(,]+$/, "");
    } else {
      beforeYear = stripped.split(/\.\s+/)[0] || stripped;
    }
    if (beforeYear) {
      const normalized = beforeYear.replace(/\s+et\s+al\.?$/i, "").replace(/\.\s*$/, "");
      // Split ACS (`A.; B.`) or APA (`A., & B.`) or narrative (`A and B`).
      if (normalized.includes(";")) {
        authorsRaw = normalized.split(";").map(s => s.trim()).filter(Boolean);
      } else {
        authorsRaw = normalized
          .split(/\s*(?:&|\band\b)\s*/i)
          .flatMap(part => {
            // Split `Smith, J., Jones, K.` into separate authors when comma-initials repeat.
            return part.split(/,\s+(?=\p{Lu}[\p{L}'’-]+,\s*\p{Lu}\.)/u);
          })
          .map(s => s.trim().replace(/[,.]+$/, ""))
          .filter(Boolean);
      }
    }
  }

  const surnameKeys = [];
  for (const chunk of authorsRaw) {
    const surname = extractSurnameFromAuthorChunk(chunk);
    const key = compactKey(surname);
    if (key) surnameKeys.push(key);
    const fullKey = compactKey(chunk);
    if (fullKey && fullKey !== key && chunk.split(/\s+/).length <= 5) {
      surnameKeys.push(fullKey);
    }
  }
  const hasEtAl = /\bet\s+al\.?/i.test(beforeYear);
  const firstSurname = authorsRaw[0] ? extractSurnameFromAuthorChunk(authorsRaw[0]) : "";
  const secondSurname = authorsRaw[1] ? extractSurnameFromAuthorChunk(authorsRaw[1]) : "";
  if (firstSurname) {
    if (hasEtAl || authorsRaw.length >= 3) displayAuthor = `${firstSurname} et al.`;
    else if (secondSurname && secondSurname !== firstSurname) displayAuthor = `${firstSurname} & ${secondSurname}`;
    else displayAuthor = firstSurname;
  }

  const beforeNorm = normalizeKey(beforeYear);
  const refNumberLabel = labelNumber ? `[${labelNumber}]` : `[${index}]`;
  const authorYearLabel = displayAuthor && year
    ? `${displayAuthor} (${year}${yearSuffix})`
    : raw.replace(listNumber, "").trim().slice(0, 42);

  return {
    index,
    labelNumber,
    year,
    yearSuffix,
    surnameKeys: [...new Set(surnameKeys)],
    beforeNorm,
    beforeCompact: compactKey(beforeYear),
    hasEtAl,
    firstSurnameKey: compactKey(firstSurname),
    authorCount: authorsRaw.length,
    refNumberLabel,
    authorYearLabel,
  };
}

function stripNonCitationSpans(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b10\.\d{4,9}\/\S+/gi, " ")
    .replace(/\barXiv\s*:\s*\S+/gi, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ");
}

function extractNumberedCitations(text) {
  const found = [];
  const re = /\[(\d{1,4}(?:\s*[-–—]\s*\d{1,4})?(?:\s*[,;]\s*\d{1,4}(?:\s*[-–—]\s*\d{1,4})?)*)\]/g;
  let match;
  while ((match = re.exec(text))) {
    const start = match.index;
    const prevChar = start > 0 ? text[start - 1] : "";
    // Skip code/subscript indexing like `array[1]` or `x[0]`.
    if (/[A-Za-z0-9_]/.test(prevChar)) continue;
    const parts = match[1].split(/[,;]/).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const range = part.match(/^(\d{1,4})\s*[-–—]\s*(\d{1,4})$/);
      if (range) {
        const a = Number(range[1]);
        const b = Number(range[2]);
        if (a >= 1 && b > a && b - a <= 50 && !(a >= 1800 && b <= 2100)) {
          for (let n = a; n <= b; n++) found.push({ number: n, label: `[${n}]` });
        }
      } else {
        const n = Number(part);
        if (n >= 1 && !(n >= 1800 && n <= 2099)) {
          found.push({ number: n, label: `[${n}]` });
        }
      }
    }
  }
  return found;
}

function cleanAuthorPart(raw) {
  let s = String(raw || "").trim();
  s = s.replace(/^(?:see(?:\s+also)?|e\.g\.|i\.e\.|cf\.|for\s+example|adapted\s+from|reviewed\s+in|citing|following|in)\s*,?\s*/i, "");
  s = s.replace(/['’]s$/i, "").trim();
  return s;
}

function parseAuthorList(authorPart) {
  const cleaned = cleanAuthorPart(authorPart);
  if (!cleaned) return null;
  if (/\d/.test(cleaned) && !/^[\p{Lu}][\p{L}\p{N}-]{1,12}$/u.test(cleaned)) return null;

  const withoutEtAl = cleaned.replace(/\s+et\s+al\.?$/i, "").trim();
  if (!withoutEtAl) return null;

  const segments = withoutEtAl.split(/\s*(?:&|\band\b|,)\s*/i).map(s => s.trim()).filter(Boolean);
  if (!segments.length || segments.length > 6) return null;

  const surnames = [];
  for (const seg of segments) {
    // Allow optional lowercase nobiliary particles followed by capitalized surname.
    if (!/^(?:(?:van|von|de|del|della|der|di|da|la|le|du|dos|das)\s+)*\p{Lu}[\p{L}'’.-]*$/iu.test(seg)) {
      return null;
    }
    const lastWord = (seg.match(/[\p{L}'’-]+$/u) || [""])[0];
    if (!lastWord || lastWord.length < 2) return null;
    if (NON_AUTHOR_WORDS.has(lastWord.toLowerCase())) return null;
    surnames.push(lastWord);
  }
  if (!surnames.length) return null;
  // Require the first segment to start with an uppercase letter (or particle + uppercase).
  if (!/^(?:(?:van|von|de|del|della|der|di|da|la|le|du|dos|das)\s+)*\p{Lu}/u.test(segments[0])) {
    return null;
  }
  return {
    raw: cleaned,
    surnames,
    firstKey: compactKey(surnames[0]),
    secondKey: surnames.length >= 2 ? compactKey(surnames[1]) : null,
    isEtAl: /\bet\s+al\.?$/i.test(cleaned),
  };
}

function expandYearTokens(yearList) {
  const out = [];
  const tokens = String(yearList || "").split(/\s*,\s*/).map(t => t.trim()).filter(Boolean);
  let lastYear = null;
  for (const tok of tokens) {
    const full = tok.match(/^((?:18|19|20)\d{2})([a-z]?)$/i);
    if (full) {
      lastYear = Number(full[1]);
      out.push({ year: lastYear, suffix: full[2].toLowerCase() });
      continue;
    }
    const bareSuffix = tok.match(/^([a-z])$/i);
    if (bareSuffix && lastYear) {
      out.push({ year: lastYear, suffix: bareSuffix[1].toLowerCase() });
      continue;
    }
    return [];
  }
  return out;
}

function extractAuthorYearCitations(text) {
  const found = [];
  const parenRanges = [];

  // 1. Parenthetical citations: `(Smith, 2020; Jones et al., 2019a, b)`
  const parenRe = /\(([^()]{4,240})\)/g;
  let match;
  while ((match = parenRe.exec(text))) {
    parenRanges.push([match.index, match.index + match[0].length]);
    const inner = match[1].trim();
    if (!/\b(?:18|19|20)\d{2}[a-z]?\b/.test(inner)) continue;

    const clauses = inner.split(";").map(c => c.trim()).filter(Boolean);
    for (let clause of clauses) {
      // Strip trailing locators like `, p. 12`, `, pp. 12–15`, `, ch. 3`.
      clause = clause.replace(/,\s*(?:pp?\.?\s*[\d–-]+|ch(?:ap)?\.?\s*\d+|secs?\.?\s*[\d.]+|figs?\.?\s*\d+|tables?\.?\s*\d+)\s*$/i, "").trim();
      const splitMatch = clause.match(/^(.+?)(?:,\s*|\s+)((?:18|19|20)\d{2}[a-z]?(?:\s*,\s*(?:(?:18|19|20)\d{2}[a-z]?|[a-z]))*)$/i);
      if (!splitMatch) continue;
      const authorInfo = parseAuthorList(splitMatch[1]);
      if (!authorInfo) continue;
      const years = expandYearTokens(splitMatch[2]);
      for (const y of years) {
        found.push({
          ...authorInfo,
          year: y.year,
          suffix: y.suffix,
          label: `${authorInfo.raw}, ${y.year}${y.suffix}`,
        });
      }
    }
  }

  // 2. Narrative citations: `Smith (2020)`, `Smith and Jones (2020)`, `Smith et al. (2020)`
  const insideParen = pos => parenRanges.some(([s, e]) => pos >= s && pos < e);
  const nameToken = "(?:(?:van|von|de|del|della|der|di|da|la|le|du|dos|das)\\s+)*\\p{Lu}[\\p{L}'’.-]*";
  const narrativeRe = new RegExp(
    `(${nameToken}(?:\\s+(?:and|&)\\s+${nameToken}|\\s+et\\s+al\\.?)?(?:['’]s)?)\\s*\\(((?:18|19|20)\\d{2}[a-z]?(?:\\s*,\\s*(?:(?:18|19|20)\\d{2}[a-z]?|[a-z]))*)\\)`,
    "gu"
  );
  while ((match = narrativeRe.exec(text))) {
    if (insideParen(match.index)) continue;
    const authorInfo = parseAuthorList(match[1]);
    if (!authorInfo) continue;
    const years = expandYearTokens(match[2]);
    for (const y of years) {
      found.push({
        ...authorInfo,
        year: y.year,
        suffix: y.suffix,
        label: `${authorInfo.raw} (${y.year}${y.suffix})`,
      });
    }
  }

  return found;
}

function matchesAuthorYearRef(cite, ref) {
  if (!ref.year || ref.year !== cite.year) return false;
  if (cite.suffix && ref.yearSuffix && cite.suffix !== ref.yearSuffix) return false;

  const firstNorm = normalizeKey(cite.surnames[0]);
  const firstMatch =
    ref.firstSurnameKey === cite.firstKey ||
    ref.surnameKeys.includes(cite.firstKey) ||
    new RegExp(`\\b${escapeRegex(firstNorm)}\\b`).test(ref.beforeNorm);
  if (!firstMatch) return false;

  // For two-author citations, check the second surname when the reference lists multiple authors.
  if (cite.secondKey && !cite.isEtAl && !ref.hasEtAl && ref.authorCount >= 2) {
    const secondNorm = normalizeKey(cite.surnames[1]);
    const secondMatch =
      ref.surnameKeys.includes(cite.secondKey) ||
      new RegExp(`\\b${escapeRegex(secondNorm)}\\b`).test(ref.beforeNorm);
    if (!secondMatch) return false;
  }
  return true;
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Conservatively cross-check in-text citations in `bodyText` against extracted
 * `references`. Returns `null` when body text or references are empty.
 */
export function extractInTextCrossCheck(bodyText, references) {
  if (!String(bodyText || "").trim() || !Array.isArray(references) || references.length === 0) {
    return null;
  }
  const cleanedBody = stripNonCitationSpans(bodyText);
  const parsedRefs = references.map((raw, idx) => parseReferenceEntryForCrossCheck(raw, idx + 1));
  const explicitNumberedCount = parsedRefs.filter(r => r.labelNumber !== null).length;
  const refsAreNumbered = explicitNumberedCount >= Math.ceil(parsedRefs.length / 2);

  const numberedCitations = extractNumberedCitations(cleanedBody);
  const authorYearCitations = extractAuthorYearCitations(cleanedBody);

  const hasNumbered = numberedCitations.length > 0;
  const hasAuthorYear = authorYearCitations.length > 0;
  if (!hasNumbered && !hasAuthorYear) {
    return { style: "none", missingInRefs: [], uncitedRefs: [], citedCount: 0 };
  }

  const style = hasNumbered && hasAuthorYear
    ? "mixed"
    : hasNumbered
      ? "numbered"
      : "author-year";

  const citedIndices = new Set();
  const missingInRefs = [];
  const missingSeen = new Set();

  const recordMissing = (label, dedupeKey = label.toLowerCase()) => {
    if (missingSeen.has(dedupeKey)) return;
    missingSeen.add(dedupeKey);
    missingInRefs.push(label);
  };

  if (hasNumbered) {
    const refByNumber = new Map();
    if (refsAreNumbered) {
      for (const ref of parsedRefs) {
        if (ref.labelNumber !== null) refByNumber.set(ref.labelNumber, ref);
      }
    }
    for (const cite of numberedCitations) {
      const target = refsAreNumbered
        ? refByNumber.get(cite.number)
        : (cite.number >= 1 && cite.number <= parsedRefs.length ? parsedRefs[cite.number - 1] : null);
      if (target) citedIndices.add(target.index);
      else recordMissing(cite.label, `num:${cite.number}`);
    }
  }

  if (hasAuthorYear) {
    for (const cite of authorYearCitations) {
      const matches = parsedRefs.filter(ref => matchesAuthorYearRef(cite, ref));
      if (matches.length > 0) {
        for (const ref of matches) citedIndices.add(ref.index);
      } else {
        const key = `ay:${cite.firstKey}|${cite.isEtAl ? "etal" : cite.secondKey || ""}|${cite.year}${cite.suffix}`;
        recordMissing(cite.label, key);
      }
    }
  }

  const uncitedRefs = parsedRefs
    .filter(ref => !citedIndices.has(ref.index))
    .map(ref => ({
      index: ref.index,
      label: style === "numbered" || (refsAreNumbered && !hasAuthorYear)
        ? ref.refNumberLabel
        : ref.authorYearLabel,
    }));

  return {
    style,
    missingInRefs,
    uncitedRefs,
    citedCount: citedIndices.size,
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Validate and extract references (plus optional in-text cross-check) from a
 * browser `File` or compatible `{ name, size, arrayBuffer(), text() }` object.
 */
export async function extractDocument(file, options = {}) {
  if (!file || typeof file.name !== "string") {
    throw new Error("Please choose a document file to read.");
  }
  const ext = getExtension(file.name);
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    throw new Error("Unsupported file type. Upload a .docx, .pdf, .txt, .md, or .bib file.");
  }
  if (typeof file.size === "number" && file.size > MAX_FILE_BYTES) {
    throw new Error("This file is larger than 20 MB. Choose a smaller document or paste the references directly.");
  }

  let text = "";
  if (ext === ".docx") {
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength > MAX_FILE_BYTES) {
      throw new Error("This file is larger than 20 MB. Choose a smaller document or paste the references directly.");
    }
    text = await extractDocxBytes(buffer);
  } else if (ext === ".pdf") {
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength > MAX_FILE_BYTES) {
      throw new Error("This file is larger than 20 MB. Choose a smaller document or paste the references directly.");
    }
    text = await extractPdfBytes(buffer, options);
  } else {
    const raw = await file.text();
    if (raw.includes("\u0000")) {
      throw new Error(`Could not read this ${ext} file. It appears to contain binary data rather than plain text.`);
    }
    text = ext === ".bib"
      ? expandLigatures(raw).replace(/\r\n?/g, "\n").trim()
      : normalizeExtractedText(raw).trim();
  }

  const detected = detectReferencesSection(text, ext);
  const crossCheck = detected.detectionMode === "heading" &&
    detected.bodyText.trim() &&
    detected.references.length > 0
    ? extractInTextCrossCheck(detected.bodyText, detected.references)
    : null;

  return {
    fileName: file.name,
    ext,
    text,
    bodyText: detected.bodyText,
    referencesText: detected.referencesText,
    references: detected.references,
    detectionMode: detected.detectionMode,
    warning: detected.warning,
    crossCheck,
  };
}
