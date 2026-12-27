import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  MAX_FILE_BYTES,
  SUPPORTED_EXTENSIONS,
  extractDocument,
  extractDocxBytes,
  extractPdfBytes,
  orderPdfPageItems,
  dehyphenateText,
  expandLigatures,
  detectReferencesSection,
  extractInTextCrossCheck,
} from "./extract.js";
import { splitBibliography } from "./bibliography.js";

// ---------------------------------------------------------------------------
// Synthetic ZIP / .docx builder for tests (supports method 0 and method 8)
// ---------------------------------------------------------------------------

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

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files, { method = 8, dataDescriptor = false } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const checksum = crc32(rawBuf);
    const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const flags = dataDescriptor ? 0x0008 : 0x0000;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(dataDescriptor ? 0 : checksum, 14);
    lh.writeUInt32LE(dataDescriptor ? 0 : compBuf.length, 18);
    lh.writeUInt32LE(dataDescriptor ? 0 : rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compBuf);
    let localEntryLen = lh.length + nameBuf.length + compBuf.length;
    if (dataDescriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(checksum, 4);
      dd.writeUInt32LE(compBuf.length, 8);
      dd.writeUInt32LE(rawBuf.length, 12);
      localParts.push(dd);
      localEntryLen += dd.length;
    }

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += localEntryLen;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const count = Object.keys(files).length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const combined = Buffer.concat([...localParts, cdBuf, eocd]);
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
}

function makeFile(name, data, { size } = {}) {
  const isText = typeof data === "string";
  const buf = isText ? Buffer.from(data, "utf8") : Buffer.from(data);
  return {
    name,
    size: size ?? buf.byteLength,
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
    async text() {
      return buf.toString("utf8");
    },
  };
}

function pdfItem(str, x, y, width, height = 10) {
  return { str, transform: [1, 0, 0, height, x, y], width, height };
}

// ---------------------------------------------------------------------------
// Constants & validation
// ---------------------------------------------------------------------------

test("exports expected constants and rejects unsupported extensions and oversize files", async () => {
  assert.equal(MAX_FILE_BYTES, 20 * 1024 * 1024);
  assert.deepEqual(SUPPORTED_EXTENSIONS, [".docx", ".pdf", ".txt", ".md", ".bib"]);

  await assert.rejects(
    () => extractDocument(makeFile("notes.rtf", "hi")),
    /Unsupported file type/i
  );
  await assert.rejects(
    () => extractDocument(makeFile("noext", "hi")),
    /Unsupported file type/i
  );
  await assert.rejects(
    () => extractDocument({
      name: "huge.pdf",
      size: MAX_FILE_BYTES + 1,
      async arrayBuffer() { throw new Error("should not be called"); },
      async text() { throw new Error("should not be called"); },
    }),
    /larger than 20 MB/i
  );
});

// ---------------------------------------------------------------------------
// Ligature expansion & de-hyphenation
// ---------------------------------------------------------------------------

test("expandLigatures converts ff/fi/fl/ffi/ffl ligatures to ASCII", () => {
  assert.equal(expandLigatures("eﬀect ﬁeld ﬂower oﬃce baﬄe ﬅ ﬆ"), "effect field flower office baffle st st");
  assert.equal(expandLigatures("plain text"), "plain text");
});

test("dehyphenateText joins wrapped words without corrupting compounds or DOIs", () => {
  assert.equal(dehyphenateText("thermo-\nmetry and classi-\nfication"), "thermometry and classification");
  assert.equal(dehyphenateText("ex\u00AD\nample"), "example");
  assert.equal(dehyphenateText("multi-\nple options"), "multiple options");
  assert.equal(dehyphenateText("high-\nly relevant"), "highly relevant");

  // Genuine hyphenated compounds stay hyphenated across line breaks.
  assert.equal(dehyphenateText("well-\nknown result"), "well-known result");
  assert.equal(dehyphenateText("self-\nreported data"), "self-reported data");
  assert.equal(dehyphenateText("multi-\nmodal model"), "multi-modal model");
  assert.equal(dehyphenateText("state-of-\nthe-art system"), "state-of-the-art system");
  assert.equal(dehyphenateText("Acid-\nBase titrations"), "Acid-Base titrations");
  assert.equal(dehyphenateText("Smith-\nJones"), "Smith-Jones");

  // DOIs keep slashes and hyphens intact when wrapped.
  assert.equal(dehyphenateText("doi:10.1145/\n3292500.3330648"), "doi:10.1145/3292500.3330648");
  assert.equal(dehyphenateText("10.1000/abc-\ndef"), "10.1000/abc-def");
  assert.equal(dehyphenateText("10.1021/acs.jchemed.\n3c01058"), "10.1021/acs.jchemed.3c01058");
});

// ---------------------------------------------------------------------------
// .docx extraction (deflate + stored + data descriptors + errors)
// ---------------------------------------------------------------------------

test("extractDocxBytes reads deflate .docx with rels hyperlinks, nested runs, entities, and instrText", async () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:r><w:t>Recent work (Smith &amp; Jones, 2020; Miller, 1953) highlights thermometry.</w:t></w:r>
      <w:del><w:r><w:delText>Deleted old text (Ghost, 1999).</w:delText></w:r></w:del>
    </w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>References</w:t></w:r></w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Smith, J., &amp; Jones, K. (2020). Study &lt;one&gt;. </w:t></w:r>
      <w:hyperlink r:id="rId1" w:history="1">
        <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>DOI</w:t></w:r>
      </w:hyperlink>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Miller, S. L. (1953). Amino Acids. Science. </w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://doi.org/10.1038/171737a0" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>CrossRef</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Kucsko et al. (2013). Thermometry. </w:t></w:r>
      <w:hyperlink r:id="rId2"><w:r><w:t>https://doi.org/10.1038/nature12373</w:t></w:r></w:hyperlink>
    </w:p>
  </w:body>
</w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://doi.org/10.1234/study.one" TargetMode="External"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://doi.org/10.1038/nature12373" TargetMode="External"/>
</Relationships>`;

  const buf = buildZip({
    "word/document.xml": docXml,
    "word/_rels/document.xml.rels": relsXml,
  }, { method: 8, dataDescriptor: true });

  const result = await extractDocument(makeFile("Paper.DOCX", buf));
  assert.equal(result.ext, ".docx");
  assert.equal(result.detectionMode, "heading");
  assert.equal(result.warning, null);
  assert.ok(!result.text.includes("Ghost, 1999"), "tracked-change deletion should be ignored");
  assert.ok(result.text.includes("Study <one>."));
  assert.ok(result.text.includes("https://doi.org/10.1234/study.one"));
  assert.ok(result.text.includes("https://doi.org/10.1038/171737a0"));
  // Visible URL must not be duplicated.
  assert.equal(result.text.match(/10\.1038\/nature12373/g)?.length, 1);
  assert.equal(result.references.length, 3);
  assert.deepEqual(result.crossCheck?.missingInRefs, []);
  assert.deepEqual(result.crossCheck?.uncitedRefs, [{ index: 3, label: "Kucsko et al. (2013)" }]);
});

test("extractDocxBytes supports stored (method 0) ZIP entries", async () => {
  const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:t>References</w:t></w:r></w:p>
      <w:p><w:r><w:t>Alpha (2021). Stored entry test. doi:10.1234/stored</w:t></w:r></w:p>
    </w:body>
  </w:document>`;
  const buf = buildZip({ "word/document.xml": docXml }, { method: 0 });
  const text = await extractDocxBytes(buf);
  assert.match(text, /Alpha \(2021\)\. Stored entry test\. doi:10\.1234\/stored/);
});

test("extractDocxBytes rejects corrupt, empty, encrypted, and non-docx ZIP files", async () => {
  await assert.rejects(() => extractDocxBytes(new ArrayBuffer(0)), /corrupted|empty/i);
  await assert.rejects(() => extractDocxBytes(Buffer.from("not a zip at all")), /corrupted|not a valid/i);
  const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  await assert.rejects(() => extractDocxBytes(ole2), /password-protected|encrypted/i);
  const wrongZip = buildZip({ "other/file.txt": "hello" }, { method: 0 });
  await assert.rejects(() => extractDocxBytes(wrongZip), /not appear to be a valid Word/i);
});

// ---------------------------------------------------------------------------
// PDF layout ordering & extraction
// ---------------------------------------------------------------------------

test("orderPdfPageItems keeps single-column pages top-to-bottom left-to-right", () => {
  const items = [
    pdfItem("Second", 50, 680, 40),
    pdfItem("line", 100, 680, 25),
    pdfItem("Title line spanning center", 50, 720, 450),
    pdfItem("Third line spanning center", 50, 650, 460),
  ];
  const ordered = orderPdfPageItems(items, 600).map(i => i.str);
  assert.deepEqual(ordered, [
    "Title line spanning center",
    "Second",
    "line",
    "Third line spanning center",
  ]);
});

test("orderPdfPageItems reads two-column body after header and before footer", () => {
  const items = [
    pdfItem("Full-width footer page 1", 80, 40, 440),
    pdfItem("Right line 2", 320, 620, 180),
    pdfItem("Left line 2", 50, 620, 200),
    pdfItem("Full-width title across both columns", 60, 740, 480),
    pdfItem("Right line 1", 320, 640, 180),
    pdfItem("Left line 1", 50, 640, 200),
    pdfItem("Right line 3", 320, 600, 180),
    pdfItem("Left line 3", 50, 600, 200),
  ];
  const ordered = orderPdfPageItems(items, 600).map(i => i.str);
  assert.deepEqual(ordered, [
    "Full-width title across both columns",
    "Left line 1",
    "Left line 2",
    "Left line 3",
    "Right line 1",
    "Right line 2",
    "Right line 3",
    "Full-width footer page 1",
  ]);
});

test("orderPdfPageItems splits vertically separated two-column bands at standalone References and Appendix headings", () => {
  const items = [
    pdfItem("Full-width title and abstract spanning columns", 54, 726, 480, 14),
    pdfItem("1. Introduction", 54, 656, 120, 11),
    pdfItem("Intro body citing [1] and [2].", 54, 640, 193, 10),
    pdfItem("More intro details [4].", 54, 536, 180, 10),
    pdfItem("2. Methods", 320, 656, 100, 11),
    pdfItem("Method details here.", 320, 640, 180, 10),
    pdfItem("More method details.", 320, 551, 187, 10),
    pdfItem("References", 54, 493, 67, 13),
    pdfItem("[1] Alpha (2020). One. doi:10.1000/one", 54, 470, 205, 10),
    pdfItem("[2] Beta (2021). Two. doi:10.1000/two", 54, 400, 205, 10),
    pdfItem("[3] Gamma (2022). Three. doi:10.1000/three", 320, 470, 184, 10),
    pdfItem("[4] Delta (2023). Four. doi:10.1000/four", 320, 400, 184, 10),
    pdfItem("Appendix A", 54, 346, 61, 12),
    pdfItem("Extra notes spanning across the full page width.", 54, 328, 374, 10),
    pdfItem("Footer page 1 spanning across center", 54, 34, 460, 9),
  ];
  const ordered = orderPdfPageItems(items, 612).map(i => i.str);
  assert.deepEqual(ordered, [
    "Full-width title and abstract spanning columns",
    "1. Introduction",
    "Intro body citing [1] and [2].",
    "More intro details [4].",
    "2. Methods",
    "Method details here.",
    "More method details.",
    "References",
    "[1] Alpha (2020). One. doi:10.1000/one",
    "[2] Beta (2021). Two. doi:10.1000/two",
    "[3] Gamma (2022). Three. doi:10.1000/three",
    "[4] Delta (2023). Four. doi:10.1000/four",
    "Appendix A",
    "Extra notes spanning across the full page width.",
    "Footer page 1 spanning across center",
  ]);
});

test("orderPdfPageItems keeps a mid-column References heading inside its column when opposite column continues", () => {
  const items = [
    pdfItem("Left prose line 1", 54, 700, 180, 10),
    pdfItem("Left prose line 2", 54, 686, 180, 10),
    pdfItem("Right prose line 1", 320, 700, 180, 10),
    pdfItem("Right prose line 2", 320, 686, 180, 10),
    pdfItem("Right prose line 3", 320, 672, 180, 10),
    pdfItem("References", 320, 646, 67, 12),
    pdfItem("Left prose line 3", 54, 658, 180, 10),
    pdfItem("Left prose line 4", 54, 644, 180, 10),
    pdfItem("Left prose line 5", 54, 630, 180, 10),
    pdfItem("[1] Alpha (2020). One.", 320, 630, 180, 10),
  ];
  const ordered = orderPdfPageItems(items, 612).map(i => i.str);
  assert.deepEqual(ordered, [
    "Left prose line 1",
    "Left prose line 2",
    "Left prose line 3",
    "Left prose line 4",
    "Left prose line 5",
    "Right prose line 1",
    "Right prose line 2",
    "Right prose line 3",
    "References",
    "[1] Alpha (2020). One.",
  ]);
});

test("extractPdfBytes uses injected pdfjs, preserves link annotations, ligatures, and de-hyphenation", async () => {
  const fakePdf = Buffer.from("%PDF-1.7\n%mock\n");
  let destroyed = false;
  const mockPdfjs = {
    getDocument() {
      return {
        promise: Promise.resolve({
          numPages: 1,
          async getPage() {
            return {
              getViewport() { return { width: 600 }; },
              async getTextContent() {
                return {
                  items: [
                    pdfItem("A ﬁeld study [1] of thermo-", 50, 700, 420),
                    pdfItem("metry.", 50, 686, 40),
                    pdfItem("References", 50, 640, 80),
                    pdfItem("[1] Green (2022). Flowers. DOI", 50, 620, 200),
                  ],
                };
              },
              async getAnnotations() {
                return [
                  { subtype: "Link", url: "https://doi.org/10.1234/flowers.2022", rect: [220, 618, 252, 632] },
                ];
              },
            };
          },
          async destroy() { destroyed = true; },
        }),
      };
    },
  };

  const result = await extractDocument(makeFile("paper.pdf", fakePdf), { pdfjs: mockPdfjs });
  assert.equal(destroyed, true);
  assert.ok(result.text.includes("A field study [1] of thermometry."));
  assert.ok(result.text.includes("https://doi.org/10.1234/flowers.2022"));
  assert.equal(result.detectionMode, "heading");
  assert.equal(result.references.length, 1);
  assert.equal(result.crossCheck?.style, "numbered");
  assert.deepEqual(result.crossCheck?.missingInRefs, []);
  assert.deepEqual(result.crossCheck?.uncitedRefs, []);
});

test("extractPdfBytes rejects non-PDF bytes and maps PasswordException clearly", async () => {
  await assert.rejects(
    () => extractPdfBytes(Buffer.from("HELLO WORLD")),
    /valid PDF/i
  );
  await assert.rejects(
    () => extractPdfBytes(Buffer.from("%PDF-1.7\n"), {
      pdfjs: {
        getDocument() {
          const err = new Error("No password given");
          err.name = "PasswordException";
          return { promise: Promise.reject(err) };
        },
      },
    }),
    /password-protected/i
  );
});

// ---------------------------------------------------------------------------
// .txt, .md, .bib extraction
// ---------------------------------------------------------------------------

test("extractDocument supports .txt, .md, .bib, and rejects binary .txt files", async () => {
  const bib = `@article{smith2020,
  author = {Smith, Jane and Jones, Bob},
  title = {A Study},
  year = {2020},
  doi = {10.1234/a.study}
}

@misc{openai2023,
  author = {OpenAI},
  title = {GPT-4 Technical Report},
  year = {2023},
  eprint = {2303.08774}
}`;
  const bibRes = await extractDocument(makeFile("refs.bib", bib));
  assert.equal(bibRes.detectionMode, "bib");
  assert.equal(bibRes.bodyText, "");
  assert.equal(bibRes.warning, null);
  assert.equal(bibRes.references.length, 2);
  assert.equal(bibRes.crossCheck, null);

  const md = `# Intro\n\nAs shown by Smith (2020).\n\n## References\n\nSmith, J. (2020). A study. doi:10.1234/a\n\n## Funding\n\nGrant 123.`;
  const mdRes = await extractDocument(makeFile("paper.md", md));
  assert.equal(mdRes.detectionMode, "heading");
  assert.equal(mdRes.references.length, 1);
  assert.ok(!mdRes.referencesText.includes("Grant 123"));

  await assert.rejects(
    () => extractDocument(makeFile("fake.txt", Buffer.from([0x61, 0x00, 0x62]))),
    /binary data/i
  );
});

// ---------------------------------------------------------------------------
// Reference section detection & fallback scanning
// ---------------------------------------------------------------------------

test("detectReferencesSection recognizes varied headings, ignores TOC, and stops at trailing sections", () => {
  for (const heading of ["References", "Bibliography", "Works Cited", "7. REFERENCES", "## References"]) {
    const doc = `Intro paragraph.\n\n${heading}\nSmith, J. (2020). Study. doi:10.1234/one\n\nAppendix\nExtra proof.`;
    const res = detectReferencesSection(doc, ".txt");
    assert.equal(res.detectionMode, "heading", `heading: ${heading}`);
    assert.equal(res.references.length, 1, `heading: ${heading}`);
    assert.ok(!res.referencesText.includes("Extra proof"), `heading: ${heading}`);
  }

  const tocDoc = [
    "Contents",
    "Introduction ........ 1",
    "References ........ 12",
    "Appendix A ........ 14",
    "See the References section for details.",
    "References",
    "Appendix ........ 14",
    "Index ........ 15",
    "Body text citing [1].",
    "References",
    "[1] Alpha (2021). One. doi:10.1000/one",
    "[2] Beta (2022). Two. doi:10.1000/two",
    "Acknowledgments",
    "Thanks to everyone.",
  ].join("\n");
  const tocRes = detectReferencesSection(tocDoc, ".txt");
  assert.equal(tocRes.detectionMode, "heading");
  assert.equal(tocRes.references.length, 2);
  assert.ok(!tocRes.referencesText.includes("Thanks to everyone"));
});

test("detectReferencesSection keeps multi-line wrapped APA references intact for splitBibliography", () => {
  const doc = [
    "Body referencing Smith (2020) and Jones (2021).",
    "References",
    "Smith, J., & Lee, M. (2020). A study of neural networks in",
    "educational environments across Europe. Journal of Learning.",
    "https://doi.org/10.1234/edu.2020",
    "Jones, K. (2021). Another paper on chemistry.",
    "Nature Chemistry, 13, 1-10. doi:10.1038/",
    "nchem.2021",
  ].join("\n");
  const res = detectReferencesSection(doc, ".txt");
  assert.equal(res.detectionMode, "heading");
  assert.equal(res.references.length, 2);
  assert.deepEqual(splitBibliography(res.referencesText), res.references);
  assert.ok(res.references[0].includes("educational environments"));
  assert.ok(res.references[0].includes("10.1234/edu.2020"));
  assert.ok(res.references[1].includes("10.1038/nchem.2021"));
});

test("detectReferencesSection falls back to whole-doc DOI/arXiv scan and reports none when absent", () => {
  const noHeading = [
    "This note cites https://doi.org/10.1038/nature12373 and again doi:10.1038/nature12373.",
    "Also see arXiv:2303.08774v2 and hep-th/9901001.",
  ].join("\n");
  const fallback = detectReferencesSection(noHeading, ".txt");
  assert.equal(fallback.detectionMode, "fallback-ids");
  assert.match(fallback.warning, /No References, Bibliography, or Works Cited heading/i);
  assert.equal(fallback.references.length, 3);
  assert.deepEqual(fallback.references, [
    "doi:10.1038/nature12373",
    "arXiv:2303.08774v2",
    "arXiv:hep-th/9901001",
  ]);

  const empty = detectReferencesSection("Just plain prose with no citations at all.", ".txt");
  assert.equal(empty.detectionMode, "none");
  assert.deepEqual(empty.references, []);
  assert.ok(empty.warning);
});

// ---------------------------------------------------------------------------
// In-text cross-check
// ---------------------------------------------------------------------------

test("extractInTextCrossCheck checks author-year citations including diacritics and suffixes", () => {
  const body = "Prior work (Smith & Jones, 2020; Högström et al., 2023) and (Missing, 2022) plus Missing (2022). Also Brown (2021a) and Brown (2021b).";
  const refs = [
    "Smith, J., & Jones, K. (2020). First study. doi:10.1/a",
    "Hogstrom, P. et al. (2023). Lab work. doi:10.1/b",
    "Brown, A. (2021a). Early note. doi:10.1/c",
    "Unused, R. (2019). Never cited. doi:10.1/d",
  ];
  const cc = extractInTextCrossCheck(body, refs);
  assert.equal(cc.style, "author-year");
  assert.equal(cc.citedCount, 3);
  assert.deepEqual(cc.missingInRefs, ["Missing, 2022", "Brown (2021b)"]);
  assert.deepEqual(cc.uncitedRefs, [{ index: 4, label: "Unused (2019)" }]);
  assert.equal(extractInTextCrossCheck("", refs), null);
  assert.equal(extractInTextCrossCheck(body, []), null);
});

test("extractDocxBytes handles split instrText runs, fldSimple, and footnotes without polluting refs", async () => {
  const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:t>References</w:t></w:r></w:p>
      <w:p>
        <w:r><w:t xml:space="preserve">Alpha (2021). Split field. </w:t></w:r>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> HYPERLINK "</w:instrText></w:r>
        <w:r><w:instrText xml:space="preserve">https://doi.org/10.1016/S0140-6736(97)11096-0"</w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>link</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
      </w:p>
      <w:p>
        <w:r><w:t xml:space="preserve">Beta (2022). Simple field. </w:t></w:r>
        <w:fldSimple w:instr='HYPERLINK "https://doi.org/10.1234/simple.2022"'>
          <w:r><w:t>here</w:t></w:r>
        </w:fldSimple>
      </w:p>
    </w:body>
  </w:document>`;
  const footnotesXml = `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>ignored</w:t></w:r></w:p></w:footnote>
    <w:footnote w:id="1"><w:p><w:r><w:t>Footnote citing doi:10.9999/fn.1</w:t></w:r></w:p></w:footnote>
  </w:footnotes>`;
  const buf = buildZip({ "word/document.xml": docXml, "word/footnotes.xml": footnotesXml });
  const res = await extractDocument(makeFile("notes.docx", buf));
  assert.equal(res.detectionMode, "heading");
  assert.equal(res.references.length, 2);
  assert.ok(res.references[0].includes("10.1016/S0140-6736(97)11096-0"));
  assert.ok(res.references[1].includes("10.1234/simple.2022"));
  assert.ok(res.text.includes("10.9999/fn.1"));
  assert.ok(!res.referencesText.includes("10.9999/fn.1"));
});

test("detectReferencesSection handles trailing-paren DOI punctuation and additional heading variants", () => {
  for (const heading of ["IV. REFERENCES", "References and Notes", "Literature Cited", "**Bibliography**"]) {
    const doc = `Body text.\n\n${heading}\nGamma (2023). Note. doi:10.1234/gamma`;
    const res = detectReferencesSection(doc, ".md");
    assert.equal(res.detectionMode, "heading", heading);
    assert.equal(res.references.length, 1, heading);
  }
  const fallback = detectReferencesSection("See (https://doi.org/10.1016/S0140-6736(97)11096-0).", ".txt");
  assert.equal(fallback.detectionMode, "fallback-ids");
  assert.deepEqual(fallback.references, ["doi:10.1016/S0140-6736(97)11096-0"]);
});

test("extractInTextCrossCheck expands numbered ranges and skips non-citation false positives", () => {
  const body = "Methods [1], [2, 4-6], and [9] were tested in (2020). See Eq. (1) and Section 2 for data.";
  const refs = [
    "[1] One (2020). A.",
    "[2] Two (2020). B.",
    "[3] Three (2020). C.",
    "[4] Four (2020). D.",
    "[5] Five (2020). E.",
    "[6] Six (2020). F.",
  ];
  const cc = extractInTextCrossCheck(body, refs);
  assert.equal(cc.style, "numbered");
  assert.equal(cc.citedCount, 5);
  assert.deepEqual(cc.missingInRefs, ["[9]"]);
  assert.deepEqual(cc.uncitedRefs, [{ index: 3, label: "[3]" }]);

  const none = extractInTextCrossCheck("Published in (2020). See Eq. (1), Section 2, Table (2021), and January (2020).", refs);
  assert.deepEqual(none, { style: "none", missingInRefs: [], uncitedRefs: [], citedCount: 0 });
});

test("extractInTextCrossCheck matches hyphenated and apostrophized second surnames via normalized fallback", () => {
  const refs = [
    "Smith, J., M. García-López, & K. Jones (2020). Hyphenated author study. doi:10.1/h1",
    "Brown, A., B. O'Brien, & C. Lee (2021). Apostrophe author study. doi:10.1/h2",
  ];
  const body = [
    "Matched (Smith & Garcia-Lopez, 2020; Brown & O'Brien, 2021).",
    "Unmatched (Smith & Garcia-Smith, 2020; Brown & O'Connor, 2021; Smith & Miller, 2020).",
  ].join(" ");
  const cc = extractInTextCrossCheck(body, refs);
  assert.equal(cc.style, "author-year");
  assert.equal(cc.citedCount, 2);
  assert.deepEqual(cc.uncitedRefs, []);
  assert.deepEqual(cc.missingInRefs, [
    "Smith & Garcia-Smith, 2020",
    "Brown & O'Connor, 2021",
    "Smith & Miller, 2020",
  ]);
});
