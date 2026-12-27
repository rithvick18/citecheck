// A PDF can break a DOI after the slash or inside the suffix. Only join
// identifier fragments, never a new DOI, numbered item or line of prose.
function continuesDOI(previous, next) {
  const tail = previous.trimEnd().match(/\b10\.\d{4,9}\/[^\s<>]*$/)?.[0];
  if (!tail || /[;,]$/.test(tail) || /^10\.\d{4,9}\//.test(next)) return false;
  return /^[\w.()/:;-]+$/.test(next) &&
    (/[/-]$/.test(tail) || /[\d_/-]/.test(next) || next.includes("."));
}

function joinDOILines(text) {
  return text.split(/\r?\n/).reduce((previous,line)=>{
    const next=line.trim();
    if (continuesDOI(previous,next)) return previous.trimEnd()+next;
    return previous+" "+next;
  });
}

// Decode presentation markup for parsing while retaining the supplied text for export.
export function citationText(value) {
  return joinDOILines(value).replace(/&#(x[\da-f]+|\d+);/gi, (entity, number) => {
    const code = number.toLowerCase().startsWith("x") ? parseInt(number.slice(1),16) : Number(number);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }).replace(/[ﬀ-ﬆ]/g, glyph=>glyph.normalize("NFKC"))
    .replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&")
    .replace(/<\/?(?:i|b|strong|em|sub|sup|jats:[\w-]+)\b[^>]*>/gi,"")
    .replace(/\[([^\]]*)\]\((https?:\/\/(?:dx\.)?doi\.org\/[^\s]+?)\)(?=[\s.,;·]|$)/gi,"$2")
    .replace(/\*+/g,"").replace(/\s+/g," ").trim();
}

// ACS names end in initials, including hyphenated initials. Consume the author
// list before splitting the title from the journal or publisher.
export function parseACS(before) {
  const author = /^([\p{L}'’.-]+(?:\s+[\p{L}'’.-]+)*),\s*(?:\p{Lu}\.(?:-\p{Lu}\.)?\s*)+/u;
  let rest = before;
  let first;
  while (rest) {
    const match = rest.match(author);
    if (!match) return null;
    first ??= match[1];
    rest = rest.slice(match[0].length);
    if (!rest.startsWith(";")) break;
    rest = rest.slice(1).trimStart();
  }
  if (!rest || /^[,(]/.test(rest)) return null;
  const title = rest.split(/\.\s+|;\s+|,\s*\d+(?:st|nd|rd|th)\s+ed\b/i)[0].trim();
  return {title, author:first, book:rest.includes(";")};
}

export const listNumber = /^\s*(?:\[\d+\]|\(\d+\)|\d+[.)])\s*/;
const bibStart = /^\s*@[a-z]+\s*[{(]/i;

// Read a group without mistaking nested title braces for the end of an entry.
function groupEnd(text, start) {
  const stack = [text[start] === "(" ? ")" : "}"];
  let quoted = false;
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") { i++; continue; }
    if (char === '"' && stack.length === 1) quoted = !quoted;
    if (quoted) continue;
    if (char === "{") stack.push("}");
    if (char === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return i;
    }
  }
  return -1;
}

export function splitBibliography(text) {
  const references = [];
  let current = "";
  function flush() {
    if (current.trim()) references.push(current.trim());
    current = "";
  }
  for (let line of text.split(/\r?\n/)) {
    if (/^\s*\\?-{3,}\s*$/.test(line) && !bibStart.test(current)) { flush(); continue; }
    while (line) {
      if (bibStart.test(current) || bibStart.test(line)) {
        if (!bibStart.test(current)) flush();
        const entry = current ? current + "\n" + line : line;
        const end = groupEnd(entry, entry.search(/[{(]/));
        if (end < 0) { current = entry; break; }
        current = entry.slice(0,end + 1);
        flush();
        line = entry.slice(end + 1).trim();
        continue;
      }
      const next = citationText(line);
      if (!next) { flush(); break; }
      const authorAndYearOnly = /\((?:18|19|20)\d{2}\)[.,]?\s*$/.test(current);
      const hasDate = /\b(?:18|19|20)\d{2}\b/.test(next);
      const bareId = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.\d{4,9}\/|^(?:arxiv\s*:|https?:\/\/arxiv\.org\/)/i.test(next);
      const priorBareId = /^(?:doi\s*:\s*)?10\.\d{4,9}\/|^arxiv\s*:/i.test(current);
      const numberedContinuation = listNumber.test(citationText(current)) && (!hasDate || bareId);
      const wrappedId = continuesDOI(current,next) ||
        (/(?:\bdoi\s*:|doi\.org\/)\s*$/i.test(current) && /^10\.\d{4,9}\//.test(next));
      const continuation = current && (wrappedId || (!listNumber.test(next) &&
        (numberedContinuation || /^\s/.test(line) || (!priorBareId && !hasDate && authorAndYearOnly && !bareId))));
      if (!continuation) flush();
      current = current ? current + "\n" + line : line;
      break;
    }
    if (!line.trim() && !bibStart.test(current)) flush();
  }
  flush();
  return references;
}

export function bibtexFields(raw) {
  if (!bibStart.test(raw)) return null;
  const fields = {};
  let cursor = raw.indexOf(",") + 1;
  if (!cursor) return fields;
  while (cursor < raw.length) {
    const match = raw.slice(cursor).match(/^\s*,?\s*([a-z]+)\s*=\s*/i);
    if (!match) break;
    const start = cursor + match[0].length;
    let end = start;
    if (raw[start] === "{") end = groupEnd(raw,start) + 1;
    else if (raw[start] === '"') {
      const close = raw.slice(start+1).search(/(?<!\\)"/);
      end = close < 0 ? -1 : start + close + 2;
    } else end = start + (raw.slice(start).match(/^[^,})\s]+/)?.[0].length || 0);
    if (end <= start) break;
    fields[match[1].toLowerCase()] = raw.slice(start,end).replace(/[{}"]/g,"").replace(/\s+/g," ").trim();
    cursor = end;
  }
  return fields;
}
