import {bibtexFields, listNumber, citationText, parseACS} from "./bibliography.js";
// Optional: replace YOUR_EMAIL with your Unpaywall contact email.
export const EMAIL = "YOUR_EMAIL";
export const unpaywallEnabled = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
export const samples = [
  "Kucsko et al. (2013). Nanometre-scale thermometry in a living cell. Nature. doi:10.1038/nature12373",
  "Miller, S. L. (1953). A Production of Amino Acids Under Possible Primitive Earth Conditions. Science. doi:10.1038/171737a0",
  "Patel (2021). Quantum clocks in freshwater algae. doi:10.9999/fake.doi.12345",
  "Wakefield et al. (1998). Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children. The Lancet. doi:10.1016/S0140-6736(97)11096-0",
  "OpenAI (2023). GPT-4 Technical Report. Journal of Machine Learning Research. arXiv:2303.08774"
];
const norm = s => (s || "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const organization = /\b(?:unions?|institut(?:es?|ions?)|societ(?:y|ies)|universit(?:y|ies)|associations?|organizations?|organisations?|commissions?|committees?|consorti(?:um|a)|academ(?:y|ies)|agenc(?:y|ies)|cent(?:er|re)s?|working groups?)\b/i;

function firstSurname(text) {
  const first = text.replace(/\s+et al\.?$/i,"").split(/\s+and\s+|\s*&\s*/i)[0];
  if (first.includes(",")) return first.split(",")[0].trim();
  const words = first.match(/[\p{L}'’-]+/gu) || [];
  return words.at(-1)?.length === 1 && words.length > 1 ? words[0] : words.at(-1);
}

function citationAuthor(text) {
  return organization.test(text) ? text.trim() : firstSurname(text);
}

function titlesAgree(a, b) {
  if (!a || !b) return false;
  a = citationText(a);
  b = citationText(b);
  if (!norm(a) || !norm(b)) return false;
  if (norm(a) === norm(b)) return true;

  // Allow an omitted subtitle after a distinctive main title. Keep competing
  // subtitles and numbered instalments distinct.
  const hasOptionalSubtitle = (full, short) => {
    const [main, subtitle] = full.split(/[:;]|\s+[–—-]\s+/,2);
    return !!subtitle?.trim() && main.trim().split(/\s+/).length >= 3 &&
      !/^\s*(?:part|volume|vol\.?|chapter|book)\s+\w/i.test(subtitle) &&
      norm(main) === norm(short);
  };
  return hasOptionalSubtitle(a,b) || hasOptionalSubtitle(b,a);
}

export function parse(raw) {
  const bib = bibtexFields(raw);
  if (bib) {
    const ids = parse([bib.doi, bib.eprint && "arXiv:" + bib.eprint].filter(Boolean).join(" "));
    return {raw, doi:ids.doi, arxiv:ids.arxiv, title:bib.title || "",
      author:bib.author ? citationAuthor(bib.author) : undefined, year:Number(bib.year) || undefined};
  }
  const citation = citationText(raw).replace(/doi\.org\/\s+(?=10\.)/i,"doi.org/");
  const doi = citation.match(/\b10\.\d{4,9}\/[^\s<>"?#]+/i)?.[0].replace(/[.,;:\]}]+$/,"").replace(/\)$/,m=>citation.split("/").at(-1).includes("(")?m:"");
  const arxiv = citation.match(/(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})/i)?.[1];
  const text = citation.replace(/(?:https?:\/\/(?:dx\.)?doi.org\/|doi\s*:\s*)?10\.\d{4,9}\/\S+|(?:https?:\/\/)?(?:arxiv\.org\/(?:abs|pdf)\/|arxiv\s*:\s*)\S+/ig,"").replace(listNumber,"").trim();
  const date = text.match(/\b(?:18|19|20)\d{2}\b/);
  const before = date ? text.slice(0,date.index).trim().replace(/[\s(,]+$/,"") : "";
  const after = date ? text.slice(date.index+4).replace(/^[\s).,:;-]+/,"") : "";
  const acs = date && parseACS(before);
  if (acs) return {raw,doi,arxiv,...acs,year:Number(date[0])};
  const quoted = text.match(/["“]([^"”]+)["”]/)?.[1];
  const parts = before.split(/\.\s+(?=[A-Z][a-z]{2})/);
  const authorOnly = /et al\.?$|,\s*[A-Z]\.?$/.test(before);
  const leadingAuthor = before && (after.length>5 || parts.length>1 || quoted || authorOnly);
  const author = leadingAuthor ? citationAuthor(parts[0]) : undefined;
  const title = (quoted || (parts.length>1 ? parts[1] : after || (authorOnly ? "" : before || text))).split(/\.\s+/)[0].replace(/[.,;(]+$/,"").trim();
  return {raw,doi,arxiv,title,year:date ? Number(date[0]):undefined,author};
}
const cr = "Crossref", oa = "OpenAlex", ss = "Semantic Scholar", pm = "Europe PMC";
const enc = encodeURIComponent;
const clean = t => t && citationText(t).replace(/^retracted:\s*/i,"").replace(/\.$/,"").trim();
function openAlex(w) {
  const name=w.authorships?.[0]?.author?.display_name;
  return {title:w.title,year:w.publication_year,author:name ? citationAuthor(name) : undefined,
    venue:w.primary_location?.source?.display_name,citations:w.cited_by_count,access:w.open_access?.oa_status,
    retracted:w.is_retracted,preprint:w.type==="preprint",doi:w.doi};
}
const backoff = () => new Promise(resolve => setTimeout(resolve,300));
const missingRecord = Symbol("HTTP 404");
const emptyObject = value => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
class MalformedResponseError extends Error {}

async function fetchRecord(url) {
  const options = {credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"};
  for (let attempt=0; attempt<2; attempt++) {
    let response;
    let data;
    try {
      response = await fetch(url,{...options,signal:AbortSignal.timeout(6500)});
      if (response.ok) data = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) throw new MalformedResponseError();
      if (attempt) throw error;
      await backoff();
      continue;
    }
    if ((response.status===429 || response.status>=500) && !attempt) {
      await backoff();
      continue;
    }
    if (response.status===404) return missingRecord;
    if (!response.ok) throw Error("HTTP "+response.status);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new MalformedResponseError();
    return data;
  }
}

function searchResults(records) {
  if (!Array.isArray(records) || records.some(record=>typeof record?.title!=="string" || !record.title.trim())) {
    throw new MalformedResponseError();
  }
  return records;
}

export async function lookup(reference, saved={}, {cache, email=EMAIL}={}) {
  const {doi,arxiv,title,year,author} = reference;
  const id = doi?.toLowerCase().split("/").map(enc).join("/");
  const jobs = [];
  function query(source,url,read,cacheKey=url) {
    jobs.push((async()=>{
      let pending=cache?.get(cacheKey);
      try {
        if(!pending) {
          pending=fetchRecord(url);
          cache?.set(cacheKey,pending);
        }
        const data=await pending;
        if(data===missingRecord) return {source,status:"Not found",httpStatus:404};
        let record;
        try {
          record=read(data);
        } catch {
          throw new MalformedResponseError();
        }
        if(record===null) return {source,status:"Not found"};
        if(source==="Unpaywall") {
          if (typeof data.is_oa!=="boolean" || (record.link!=null && typeof record.link!=="string")) throw new MalformedResponseError();
          return {source,status:"Checked",link:record.link};
        }
        const title=typeof record?.title==="string" ? clean(record.title) : "";
        if(!title) throw new MalformedResponseError();
        return {source,status:"Found",...record,retracted:!!record.retracted || /^retracted:/i.test(record.title),title};
      } catch(err) {
        // Allow a fresh attempt next time, including after a malformed response.
        if (cache?.get(cacheKey)===pending) cache?.delete(cacheKey);
        const malformed=err instanceof MalformedResponseError;
        if (malformed) console.warn("CiteCheck: malformed response from "+source+".");
        const failure=malformed ? "Malformed response" : err.message;
        const fallback=Object.hasOwn(saved,reference.raw) && saved[reference.raw].find(r=>r.source===source);
        return {...fallback,source,status:"Unavailable",failure,
          ...(fallback ? {saved:true,savedStatus:fallback.status} : {})};
      }
    })());
  }
  if(doi) {
    query(cr,"https://api.crossref.org/works/"+id,d=>{
      const m=d.message;
      if (emptyObject(d) || m===null || emptyObject(m)) return null;
      return {title:Array.isArray(m.title) ? m.title[0] : undefined,year:(m.published||m.issued)?.["date-parts"]?.[0]?.[0],author:m.author?.[0]?.name || m.author?.[0]?.family,venue:m["container-title"]?.[0],preprint:m.type==="posted-content"};
    });
    query(oa,"https://api.openalex.org/works/https://doi.org/"+id,d=>emptyObject(d) ? null : openAlex(d));
    query(pm,"https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=DOI:%22"+id+"%22&format=json",d=>{
      if (emptyObject(d)) return null;
      const p=searchResults(d.resultList.result)[0];
      if (!p) return null;
      const name=p.authorString?.split(",")[0]?.trim();
      return {title:p.title,year:Number(p.pubYear),author:organization.test(name) ? name : name?.split(" ")[0],
        venue:p.journalTitle,retracted:/retracted publication/i.test(p.pubType||"")};
    });
    if(unpaywallEnabled(email)) query("Unpaywall","https://api.unpaywall.org/v2/"+id+"?email="+enc(email),d=>({link:d.best_oa_location?.url}));
  } else if(title) {
    query(oa,"https://api.openalex.org/works?search="+enc(title)+"&per_page=10",d=>{
      const matches=searchResults(d.results).filter(w=>{
        if(!titlesAgree(w.title,title)) return false;
        if(!reference.book) return true;
        return w.type!=="book-review" && norm(openAlex(w).author)===norm(author);
      });
      const score=w=>Number(!!year && w.publication_year===year) +
        Number(!!author && !organization.test(author) && norm(openAlex(w).author)===norm(author));
      matches.sort((a,b)=>score(b)-score(a));
      const w=matches.find(w=>arxiv && w.doi?.toLowerCase().endsWith("arxiv."+arxiv)) || matches[0];
      if(arxiv && !w?.doi?.toLowerCase().endsWith("arxiv."+arxiv)) return null;
      return w ? openAlex(w):null;
    },"OpenAlex:title:"+norm(title));
  }
  if(doi||arxiv) query(ss,"https://api.semanticscholar.org/graph/v1/paper/"+(doi?"DOI:"+id:"arXiv:"+arxiv)+"?fields=title,year,venue,externalIds",
    p=>emptyObject(p) ? null : ({title:p.title,year:p.year,venue:p.venue,doi:p.externalIds?.DOI,preprint:!!arxiv && (!p.venue || /arxiv|corr/i.test(p.venue)) && (!p.externalIds?.DOI || /10\.48550\/arxiv/i.test(p.externalIds.DOI))}));
  const evidence=await Promise.all(jobs);
  if (reference.book && !doi && !arxiv && title && author && !evidence.some(e=>e.status==="Found")) {
    const url="https://openlibrary.org/search.json?title="+enc(title)+"&author="+enc(author)+
      "&fields=title,author_name,publish_year&limit=10";
    query("Open Library",url,data=>{
      const matches=searchResults(data.docs).filter(book=>titlesAgree(book.title,title) &&
        book.author_name?.some(name=>norm(citationAuthor(name))===norm(author)));
      const book=matches.find(item=>item.publish_year?.includes(year)) || matches[0];
      if (!book) return null;
      const years=book.publish_year || [];
      return {title:book.title,author:citationAuthor(book.author_name.find(name=>norm(citationAuthor(name))===norm(author))),
        year:years.includes(year) ? year : undefined};
    });
    evidence.push(await jobs.at(-1));
  }
  // Bare arXiv IDs have no title to search until Semantic Scholar resolves them.
  if(arxiv && !doi && !title && evidence[0]?.status==="Found") {
    const resolved=evidence[0].title;
    query(oa,"https://api.openalex.org/works?search="+enc(resolved)+"&per_page=10",d=>{
      const w=searchResults(d.results).find(w=>w.doi?.toLowerCase().endsWith("arxiv."+arxiv));
      return w ? openAlex(w):null;
    });
    evidence.push(await jobs.at(-1));
  }
  return {reference,evidence};
}
export function classify({reference:r,evidence}) {
  const found=evidence.filter(e=>e.status==="Found");
  const votes=e=>found.filter(f=>e.year && e.year===f.year && titlesAgree(e.title,f.title)).length;
  const best=found.find(e=>e.source===cr) || found.sort((a,b)=>votes(b)-votes(a))[0];
  const discrepancies=[];
  const correct={};
  const sameTitle=best && titlesAgree(r.title,best.title);
  const differentTitle=best?.title && r.title && !sameTitle;
  for(const field of ["title","year","author"]) {
    const value=best?.[field] || found.find(e=>e[field] && titlesAgree(e.title,best.title))?.[field];
    correct[field]=value;
    if (!value || !r[field]) continue;
    if (field==="author" && (organization.test(r.author) || organization.test(value))) continue;
    const differs=field==="title" ? differentTitle : norm(String(value))!==norm(String(r[field]));
    if (differs) discrepancies.push(field);
  }
  const count=best?votes(best):0;
  const indexes=evidence.filter(e=>e.source!=="Unpaywall");
  const absent=indexes.length>0 && indexes.every(e=>e.status==="Not found" && (r.doi || e.httpStatus===404));
  const verdict=!best ? (absent?"Not found anywhere":null)
    : found.some(e=>e.retracted)?"Retracted"
    : found.some(e=>e.preprint) && !found.some(e=>e.preprint===false && e.venue)?"Preprint only"
    : r.doi && differentTitle?"Metadata mismatch":"Verified";
  const differences=verdict==="Metadata mismatch" ? discrepancies : [];
  const notes=verdict==="Metadata mismatch" ? [] : discrepancies.map(field=>{
    const edition=field==="year" && sameTitle ? ", likely a different edition or publication date" : "";
    return "Check: "+field+" differs ("+r[field]+" vs "+correct[field]+")"+edition+".";
  });
  if (r.book && best && !correct.year) notes.push("Check: title and author confirmed. The cited edition and year are unconfirmed.");
  const confidence = (r.doi && sameTitle) || count >= 3 ? "High" : count === 2 ? "Medium" : "Low";
  return {reference:r,evidence,correct,differences,notes,verdict,confidence};
}
