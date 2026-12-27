import test from "node:test";
import assert from "node:assert/strict";
import {splitBibliography} from "./bibliography.js";
import {parse, classify} from "./script.js";

function crossref(raw, metadata) {
  return classify({
    reference:parse(raw),
    evidence:[{source:"Crossref",status:"Found",...metadata}]
  });
}

test("wrapped DOI fragments stay together and a separate DOI stays separate",()=>{
  const next = "10.1038/nature12373";
  for (const wrapped of ["10.1021/\nacs.jchemed.3c01058","10.1021/acs.jchemed.\n3c01058","10.1021/acs.jchemed.3c\n01058"]) {
    const raw = "Smith (2024). A chemistry study. doi:"+wrapped;
    const entries = splitBibliography(raw+"\n"+next);
    assert.deepEqual(entries,[raw,next]);
    assert.equal(parse(entries[0]).doi,"10.1021/acs.jchemed.3c01058");
  }
});

test("DOI prefix and trailing full stop preserve internal parentheses",()=>{
  const item=parse("Wakefield et al. (1998). A study. DOI: 10.1016/S0140-6736(97)11096-0.");
  assert.equal(item.doi,"10.1016/S0140-6736(97)11096-0");
  assert.equal(item.title,"A study");
});

test("PDF ligatures expand for title search and raw input survives export",()=>{
  const raw="Green (2022). A ﬁeld guide to ﬂowers.";
  const item=parse(raw);
  assert.equal(item.title,"A field guide to flowers");
  assert.equal(item.raw,raw);
});

test("smart quotes and en dashes match punctuation variants",()=>{
  const result=crossref("Jones (2018). “Acid–Base Titrations.” Science. doi:10.1234/ab",
    {title:"Acid-Base Titrations",year:2018,author:"Jones"});
  assert.equal(result.reference.title,"Acid–Base Titrations");
  assert.equal(result.verdict,"Verified");
});

test("IUPAC Gold Book DOI and title give high confidence with a year note",()=>{
  const result=crossref("(22) International Union of Pure and Applied Chemistry. Retardation Factor. Compendium of Chemical Terminology (the Gold Book), 5th ed.; IUPAC, 2025. DOI: 10.1351/goldbook.R05353.",
    {title:"retardation factor",year:2014,author:"IUPAC"});
  assert.equal(result.verdict,"Verified");
  assert.equal(result.confidence,"High");
  assert.equal(result.notes.length,1);
  assert.match(result.notes[0],/year differs \(2025 vs 2014\)/);
});

test("personal author drift stays advisory and a different title still fails",()=>{
  const raw="García (2025). Coastal Habitats. doi:10.1234/habitats";
  const result=crossref(raw,{title:"Coastal Habitats",author:"Jones",year:2014});
  assert.equal(result.confidence,"High");
  assert.equal(result.notes.length,2);
  const wrong=crossref(raw,{title:"Freshwater Habitats",author:"García",year:2025});
  assert.equal(wrong.verdict,"Metadata mismatch");
  assert.equal(wrong.confidence,"Low");
});

test("book title stops before edition and publisher with no DOI",()=>{
  const item=parse("(3) Lancaster, M. *Green Chemistry: An Introductory Text*, 3rd ed.; Royal Society of Chemistry: Cambridge, 2016.");
  assert.equal(item.title,"Green Chemistry: An Introductory Text");
  assert.equal(item.author,"Lancaster");
  assert.equal(item.year,2016);
  assert.equal(item.book,true);
  assert.equal(item.doi,undefined);
});

test("versioned arXiv PDF URL resolves to its base ID",()=>{
  const item=parse("OpenAI (2023). GPT-4 Technical Report. https://arxiv.org/pdf/2303.08774v6.pdf");
  assert.equal(item.arxiv,"2303.08774");
  assert.equal(item.title,"GPT-4 Technical Report");
});

test("diacritics in et al. surnames survive parsing and compare accent-insensitively",()=>{
  const result=crossref("Högström et al. (2023). Laboratory Work in Schools. doi:10.1234/abc",
    {title:"Laboratory work in schools",year:2023,author:"Hogstrom"});
  assert.equal(result.reference.author,"Högström");
  assert.deepEqual(result.notes,[]);
});
