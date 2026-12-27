import test from "node:test";
import assert from "node:assert/strict";
import {samples,parse,lookup,classify} from "./script.js";
import saved from "./samples.json" with {type:"json"};

const expected=["Verified","Metadata mismatch","Not found anywhere","Retracted","Preprint only"];
test("sample evidence supports each verdict without provider calls",()=>{
  for(const [i,raw] of samples.entries()){
    const result=classify({reference:parse(raw),evidence:saved[raw]});
    assert.equal(result.verdict,expected[i]);
    if(i===0) assert.equal(result.confidence,"High");
    if(i===1) assert.deepEqual(result.differences,["title","author"]);
  }
});
test("bare identifiers, title plus year and author parsing",()=>{
  assert.equal(parse(samples[3]).doi,"10.1016/S0140-6736(97)11096-0");
  assert.equal(parse("https://arxiv.org/abs/2303.08774v2").arxiv,"2303.08774");
  assert.equal(parse("Nanometre-scale thermometry in a living cell (2013)").title,"Nanometre-scale thermometry in a living cell");
  assert.equal(parse("Kucsko, G. (2013). Thermometry. Nature.").author,"Kucsko");
});
test("one provider offline leaves the others usable",async t=>{
  t.mock.method(globalThis,"fetch",async url=>{
    if(!url.includes("openalex.org")) throw Error("offline");
    return Response.json({title:"A study",publication_year:2020,cited_by_count:3});
  });
  const result=classify(await lookup(parse("A study (2020). doi:10.1234/abc")));
  assert.equal(result.verdict,"Verified");
  assert.equal(result.evidence.filter(e=>e.failure).length,3);
});
test("outage is distinct from absence and cached results disclose failures",async t=>{
  t.mock.method(globalThis,"fetch",async()=>{throw Error("offline")});
  assert.equal(classify(await lookup(parse("10.1234/abc"),saved)).verdict,null);
  for(const raw of samples){
    const data=await lookup(parse(raw),saved);
    assert.ok(data.evidence.every(e=>e.failure && e.status==="Unavailable"));
    assert.equal(classify(data).verdict,null);
  }
});
test("title search ignores unrelated hits and checks year",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({results:[
    {title:"Another study",publication_year:2020},{title:"A study",publication_year:2019}
  ]}));
  const result=classify(await lookup(parse("A study (2020)")));
  assert.equal(result.verdict,"Verified");
  assert.equal(result.correct.year,2019);
  assert.match(result.notes[0], /year differs \(2020 vs 2019\)/);
});

test("a strong DOI title match keeps year and author differences advisory",()=>{
  const reference=parse("Smith (2025). A Guide to Cell Biology. doi:10.1234/cell");
  const evidence=[{source:"Crossref",status:"Found",title:"A Guide to Cell Biology: An Introduction",year:2014,author:"Jones"}];
  const result=classify({reference,evidence});
  assert.equal(result.verdict,"Verified");
  assert.deepEqual(result.differences,[]);
  assert.deepEqual(result.notes,[
    "Check: year differs (2025 vs 2014), likely a different edition or publication date.",
    "Check: author differs (Smith vs Jones)."
  ]);
});

test("a shared main title and conflicting subtitles still flag a wrong DOI",()=>{
  const reference=parse("Smith (2014). A Guide to Cell Biology: DNA Repair. doi:10.1234/cell");
  const evidence=[{source:"Crossref",status:"Found",title:"A Guide to Cell Biology: Protein Folding",year:2014,author:"Smith"}];
  const result=classify({reference,evidence});
  assert.equal(result.verdict,"Metadata mismatch");
  assert.deepEqual(result.differences,["title"]);
  assert.deepEqual(result.notes,[]);
});

test("corporate author strings bypass surname checks in text, BibTeX, and registry results",()=>{
  const citations=[
    "International Union of Crystallography (2025). A Guide to Cell Biology. doi:10.1234/cell",
    "National Institute of Biology (2025). A Guide to Cell Biology. doi:10.1234/cell",
    "The Society for Cell Biology (2025). A Guide to Cell Biology. doi:10.1234/cell",
    "@article{guide, author={{Example University}}, title={A Guide to Cell Biology}, year={2025}, doi={10.1234/cell}}"
  ];
  const evidence=[{source:"Crossref",status:"Found",title:"A Guide to Cell Biology",year:2025,author:"Jones"}];
  for (const raw of citations) {
    const reference=parse(raw);
    assert.match(reference.author,/Union|Institute|Society|University/);
    const result=classify({reference,evidence});
    assert.equal(result.verdict,"Verified");
    assert.deepEqual(result.notes,[]);
  }
  const reference=parse("Smith (2025). A Guide to Cell Biology. doi:10.1234/cell");
  const result=classify({reference,evidence:[{...evidence[0],author:"Example University"}]});
  assert.deepEqual(result.notes,[]);
});
