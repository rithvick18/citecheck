import test from "node:test";
import assert from "node:assert/strict";
import {splitBibliography} from "./bibliography.js";
import {parse,lookup,classify,samples} from "./script.js";
import saved from "./samples.json" with {type:"json"};

const citation="Smith (2024). A numbered citation. doi:10.1234/abc";
test("numbered lists accept all three markers",()=>{
  const refs=splitBibliography(["1. ","[2] ","(3) "].map(mark=>mark+citation).join("\n"));
  assert.equal(refs.length,3);
  assert.deepEqual(refs.map(ref=>parse(ref).author),["Smith","Smith","Smith"]);
});
test("wrapped references join and one-line references remain separate",()=>{
  const refs=splitBibliography("1. Smith (2024). A title wrapped\nonto another line. doi:10.1234/wrap\n[2] "+citation);
  assert.equal(refs.length,2);
  assert.equal(parse(refs[0]).title,"A title wrapped onto another line");
  assert.deepEqual(splitBibliography(samples.join("\n")),samples);
  assert.equal(splitBibliography("Smith (2024).\nA title on the next line.").length,1);
});
test("BibTeX handles nested braces, quotes and numeric fields in mixed lists",()=>{
  const bib='@article{key,\n title={An {RNA} study, revisited},\n author="Smith, J. and Jones, A.",\n year=2024,\n doi={10.1234/xyz}\n}';
  const refs=splitBibliography(citation+"\n"+bib);
  const {title,author,year,doi}=parse(refs[1]);
  assert.deepEqual({title,author,year,doi},{title:"An RNA study, revisited",author:"Smith",year:2024,doi:"10.1234/xyz"});
});
test("DOI-free search uses the pasted first author and year to rank exact titles",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({results:["Jones","Smith"].map(name=>({
    title:"A shared title",publication_year:2024,authorships:[{author:{display_name:"J. "+name}}]
  }))}));
  const result=classify(await lookup(parse("Jane Smith (2024). A shared title.")));
  assert.equal(result.correct.author,"Smith");
  assert.equal(result.verdict,"Verified");
});
test("429 and network errors retry once and unavailable sources cannot imply absence",async t=>{
  const counts=new Map();
  t.mock.method(globalThis,"fetch",async url=>{
    counts.set(url,(counts.get(url)||0)+1);
    if(url.includes("crossref")) return new Response(null,{status:429});
    if(url.includes("openalex")) throw new TypeError("Network failure");
    return new Response(null,{status:404});
  });
  const result=classify(await lookup(parse("10.1234/xyz")));
  assert.deepEqual([...counts.values()],[2,2,1,1]);
  assert.equal(result.evidence.filter(e=>e.status==="Unavailable").length,2);
  assert.equal(result.verdict,null);
});
test("same DOI shares in-flight and completed requests while preserving pasted metadata",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  const cache=new Map();
  const one=parse("10.1234/ABC"), two=parse(citation);
  const [,second]=await Promise.all([lookup(one,{}, {cache}),lookup(two,{}, {cache})]);
  assert.equal((await lookup(one,{}, {cache})).reference.raw,one.raw);
  assert.equal(second.reference.raw,two.raw);
  assert.equal(classify(second).verdict,"Not found anywhere");
  assert.equal(fetch.mock.callCount(),4);
});
test("only opted-in samples can use fallback and it never pollutes the cache",async t=>{
  t.mock.method(globalThis,"fetch",async()=>{throw new TypeError("offline")});
  const reference=parse(samples[0]);
  const cache=new Map();
  const [sample,pasted]=await Promise.all([lookup(reference,saved,{cache}),lookup(reference,{}, {cache})]);
  assert.ok(sample.evidence.every(e=>e.saved && e.status==="Unavailable"));
  assert.equal(classify(sample).verdict,null);
  assert.ok(pasted.evidence.every(e=>!e.saved && e.status==="Unavailable"));
});
test("Unpaywall placeholder stays disabled and the opt-in path builds a query",async t=>{
  const urls=[];
  t.mock.method(globalThis,"fetch",async url=>{
    urls.push(new URL(url));
    return new Response(null,{status:404});
  });
  await lookup(parse("10.1234/xyz"));
  assert.ok(urls.every(url=>url.hostname!=="api.unpaywall.org"));
  const fixtureContact=["YOUR_EMAIL","example.invalid"].join("@");
  await lookup(parse("10.1234/xyz"),{}, {email:fixtureContact});
  assert.equal(urls.find(url=>url.hostname==="api.unpaywall.org").searchParams.get("email"),fixtureContact);
});

test("ACS initials end before single-word articles, hyphenated titles and short journal names",()=>{
  for(const title of ["A Systematic Review of Research", "Re-imagining Chemistry", "Up-to-Date Analysis"]) {
    const raw="(5)Gericke, N.; Lin, C.-K.; Wallin, J. "+title+". *Stud. Sci. Educ.* **2023**, 59 (2), 245–285.";
    const parsed=parse(raw);
    assert.equal(parsed.title,title);
    assert.equal(parsed.author,"Gericke");
    assert.equal(parsed.year,2023);
  }
});

test("numbered Markdown, numeric entities and DOI links preserve identifiers",()=>{
  const refs=splitBibliography("**(7)&#x20;**&#x4E;aimi, W. Teaching Chemistry. J. Chem. Educ. **2024**, 101, 1. [DOI](https://doi.org/10.1021/example) ·\n**(8)** Lin, C.-K. A Study. Journal 2023. [DOI: 10.1234/abc](https://doi.org/10.1234/abc?utm_source=chatgpt.com)\n\\-----");
  assert.equal(refs.length,2);
  assert.equal(parse(refs[0]).author,"Naimi");
  assert.deepEqual(refs.map(ref=>parse(ref).doi),["10.1021/example","10.1234/abc"]);
});

test("registry markup and italicized species names match without hiding real title changes",()=>{
  const reference=parse("(9) Okoduwa, S. I. R.; Adeyi, A. A. Rose (*Rosa setigera*) Flowers. Journal 2015. DOI: 10.1155/2015/381721");
  const evidence=[{source:"Crossref",status:"Found",title:"Rose (<i>Rosa setigera</i>) Flowers",year:2015}];
  assert.equal(classify({reference,evidence}).verdict,"Verified");
  evidence[0].title="Rose (<i>Rosa canina</i>) Flowers";
  assert.equal(classify({reference,evidence}).verdict,"Metadata mismatch");
});

test("ACS books exclude publisher and edition and reject book reviews",async t=>{
  const book=parse("(1) Anastas, P. T.; Warner, J. C. *Green Chemistry: Theory and Practice*; Oxford University Press: New York, 1998.");
  assert.equal(book.title,"Green Chemistry: Theory and Practice");
  const reference=parse("(12)Harris, D. C.; Lucy, C. A. *Quantitative Chemical Analysis*, 10th ed.; W. H. Freeman: New York, 2020");
  assert.equal(reference.title,"Quantitative Chemical Analysis");
  t.mock.method(globalThis,"fetch",async url=>{
    if(url.includes("openalex.org")) return Response.json({results:[
      {title:reference.title,type:"book-review",authorships:[{author:{display_name:"Daniel Harris"}}],publication_year:1944}
    ]});
    return Response.json({docs:[{title:reference.title,author_name:["Daniel C. Harris"],publish_year:[2019]}]});
  });
  const result=classify(await lookup(reference));
  assert.equal(result.verdict,"Verified");
  assert.equal(result.evidence[0].status,"Not found");
  assert.match(result.notes[0],/edition and year are unconfirmed/);
});

test("empty HTTP 200 results count as not found for DOI lookups",async t=>{
  t.mock.method(globalThis,"fetch",async url=>url.includes("www.ebi.ac.uk")
    ? Response.json({resultList:{result:[]}})
    : new Response(null,{status:404}));
  const result=classify(await lookup(parse(citation)));
  assert.equal(result.evidence.filter(e=>e.httpStatus===404).length,3);
  assert.equal(result.evidence.find(e=>e.source==="Europe PMC").status,"Not found");
  assert.equal(result.verdict,"Not found anywhere");
});

test("fabricated DOI sample shows Not found anywhere when sources return empty HTTP 200",async t=>{
  let unavailable=false;
  t.mock.method(globalThis,"fetch",async url=>{
    if(unavailable && url.includes("semanticscholar")) return new Response(null,{status:503});
    if(url.includes("crossref")) return Response.json({status:"ok",message:{}});
    if(url.includes("www.ebi.ac.uk")) return Response.json({resultList:{result:[]}});
    if(url.includes("openalex")) return Response.json(url.includes("search=") ? {results:[]} : {});
    if(url.includes("semanticscholar")) return Response.json({});
    return new Response(null,{status:404});
  });
  const fakeDoi=classify(await lookup(parse(samples[2])));
  assert.ok(fakeDoi.evidence.every(e=>e.status==="Not found"));
  assert.equal(fakeDoi.verdict,"Not found anywhere");

  const titleOnly=classify(await lookup(parse("Unmatched title without identifier (2025)")));
  assert.equal(titleOnly.evidence.find(e=>e.source==="OpenAlex").status,"Not found");
  assert.equal(titleOnly.verdict,null);

  unavailable=true;
  const mixed=classify(await lookup(parse(samples[2])));
  assert.equal(mixed.evidence.find(e=>e.source==="Semantic Scholar").status,"Unavailable");
  assert.equal(mixed.verdict,null);
});

test("server errors and timeouts retry once and all unavailable stays insufficient",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",async url=>{
    if(url.includes("crossref")) throw new DOMException("Timed out","TimeoutError");
    return new Response(null,{status:503});
  });
  const result=classify(await lookup(parse(citation)));
  assert.equal(fetch.mock.callCount(),8);
  assert.ok(result.evidence.every(e=>e.status==="Unavailable"));
  assert.equal(result.verdict,null);
});

test("malformed body or metadata is logged and evicted without blocking a match",async t=>{
  let healthy=false;
  const warn=t.mock.method(console,"warn",()=>{});
  t.mock.method(globalThis,"fetch",async url=>{
    if(url.includes("crossref")) return healthy
      ? Response.json({message:{title:["A numbered citation"]}})
      : new Response("{");
    if(url.includes("www.ebi.ac.uk")) return Response.json({resultList:{result:"wrong type"}});
    if(url.includes("openalex")) return Response.json({title:"A numbered citation"});
    return new Response(null,{status:404});
  });
  const reference=parse(citation);
  const cache=new Map();
  const first=classify(await lookup(reference,{}, {cache}));
  assert.equal(first.verdict,"Verified");
  assert.equal(first.evidence.filter(e=>e.failure==="Malformed response").length,2);
  assert.equal(warn.mock.callCount(),2);
  healthy=true;
  const next=await lookup(reference,{}, {cache});
  assert.equal(next.evidence.find(e=>e.source==="Crossref").status,"Found");
});
