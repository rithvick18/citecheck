import {explain, providers, providerUrl} from "./providers.js";
import {audit} from "./audit.js";
import {splitBibliography} from "./bibliography.js";
import {extractDocument, MAX_FILE_BYTES, SUPPORTED_EXTENSIONS} from "./extract.js";
import {samples,EMAIL,unpaywallEnabled} from "./script.js";
let reportResults=[];
let approvedProvider=null;
let approvedSources=false;
let pendingConsent=null;
let uploadMeta=null;
let lastCrossCheck=null;
let isChecking=false;
let isReadingFile=false;
let activeReadId=0;
let dragDepth=0;
const $=id=>document.getElementById(id);
function resetProviderConsent(){
  approvedProvider=null;
}
function updateKeyIndicator(){
  const status=$("key").value.trim() ? "Key entered ✓" : "";
  $("key-entered").textContent=status;
  $("key-summary").textContent=status;
}
function requestConsent({title,description,remember,trigger}){
  if (pendingConsent) return Promise.resolve({allowed:false,remembered:false});
  $("consent-heading").textContent=title;
  $("consent-destination").textContent=description;
  $("remember-label").textContent=remember;
  $("remember-consent").checked=false;
  return new Promise(resolve=>{
    pendingConsent={resolve,trigger};
    $("external-consent").showModal();
  });
}
function finishConsent(allowed){
  if (!pendingConsent) return;
  const {resolve,trigger}=pendingConsent;
  pendingConsent=null;
  $("external-consent").close();
  trigger.focus({preventScroll:true});
  resolve({allowed,remembered:allowed && $("remember-consent").checked});
}
$("consent-allow").onclick=()=>finishConsent(true);
$("consent-cancel").onclick=()=>finishConsent(false);
$("external-consent").addEventListener("cancel",event=>{
  event.preventDefault();
  finishConsent(false);
});
const lines=()=>splitBibliography($("refs").value);
function add(parent,tag,text=""){
  const el=document.createElement(tag);
  el.textContent=text;
  parent.append(el);
  return el;
}
function setBanner(id,text,tone=""){
  const el=$(id);
  el.textContent=text;
  el.hidden=!text;
  if (id==="upload-status") {
    el.className=tone ? "upload-status is-"+tone : "upload-status";
  }
}
function setUploadDisabled(disabled){
  $("doc-file").disabled=disabled;
  $("drop-zone").classList.toggle("is-disabled",disabled);
}
function formatRefCount(n){
  return n+" reference"+(n===1?"":"s");
}
function renderCrossCheck(crossCheck,{edited=false}={}){
  const section=$("cross-check");
  const summary=$("cross-check-summary");
  const body=$("cross-check-body");
  body.replaceChildren();
  const missing=crossCheck?.missingInRefs||[];
  const uncited=crossCheck?.uncitedRefs||[];
  const citedCount=crossCheck?.citedCount||0;
  if (!crossCheck || (missing.length===0 && uncited.length===0 && citedCount===0)) {
    summary.textContent="";
    section.hidden=true;
    return;
  }
  const styleLabel=crossCheck.style==="author-year" ? "Author–year citations"
    : crossCheck.style==="numbered" ? "Numbered citations"
    : crossCheck.style==="mixed" ? "Mixed citation styles" : "";
  if (missing.length===0 && uncited.length===0) {
    summary.textContent="All "+citedCount+" cited "+(citedCount===1?"entry matches":"entries match")+" the reference list."+(styleLabel?" ("+styleLabel+".)":"");
  } else {
    const parts=[];
    if (citedCount>0) parts.push("Checked "+citedCount+" cited "+(citedCount===1?"entry":"entries")+" in the document body.");
    if (styleLabel) parts.push(styleLabel+".");
    parts.push("Separate from source verification verdicts above.");
    summary.textContent=parts.join(" ");
  }
  if (missing.length>0) {
    const group=add(body,"div");
    group.className="cross-check-group";
    add(group,"h3","In-text citations with no matching reference ("+missing.length+")");
    const list=add(group,"ul");
    list.className="cross-check-chips";
    for (const item of missing) add(list,"li",item);
  }
  if (uncited.length>0) {
    const group=add(body,"div");
    group.className="cross-check-group";
    add(group,"h3","Reference entries never cited in text ("+uncited.length+")");
    const list=add(group,"ul");
    list.className="cross-check-list";
    for (const item of uncited) {
      const label=item.label && item.label!=="["+item.index+"]"
        ? "#"+item.index+" — "+item.label
        : item.label || "#"+item.index;
      add(list,"li",label);
    }
  }
  if (edited) {
    const note=add(body,"p","Based on the uploaded document before manual edits.");
    note.className="cross-check-note";
  }
  section.hidden=false;
}
function clearUploadState(){
  activeReadId++;
  isReadingFile=false;
  uploadMeta=null;
  lastCrossCheck=null;
  setUploadDisabled(isChecking);
  setBanner("upload-status","");
  setBanner("upload-warning","");
  setBanner("upload-error","");
  renderCrossCheck(null);
}
function handleRefsEdited(){
  const n=lines().length;
  update();
  if (!uploadMeta) return;
  if (n===0 && !$("refs").value.trim()) {
    clearUploadState();
    return;
  }
  uploadMeta.edited=true;
  setBanner("upload-status","Edited · "+formatRefCount(n),"edited");
  if (lastCrossCheck) renderCrossCheck(lastCrossCheck,{edited:true});
}
function showInputGuidance(n){
  $("count").textContent=formatRefCount(n);
  const message=n===0 ? "Paste a reference to get started, or try the samples."
    : n>=200 ? "This list may take a while. CiteCheck queues the references and shows progress as they finish." : "";
  const guidance=$("input-guidance");
  if (guidance.textContent!==message) guidance.textContent=message;
}
function update(){
  const n=lines().length;
  showInputGuidance(n);
  $("check").disabled=!n || isChecking;
}
$("doc-file").accept=SUPPORTED_EXTENSIONS.join(",");
$("upload-formats").textContent=SUPPORTED_EXTENSIONS.join(", ")+" · Up to "+Math.round(MAX_FILE_BYTES/(1024*1024))+" MB";
async function processUploadedFile(file,totalSelected=1){
  if (!file || isChecking || isReadingFile) return;
  const readId=++activeReadId;
  const prevStatus=$("upload-status").textContent;
  const prevStatusClass=$("upload-status").className;
  const prevStatusHidden=$("upload-status").hidden;
  const prevWarning=$("upload-warning").textContent;
  const extraFilesNote=totalSelected>1 ? "Only the first file was read ("+totalSelected+" selected)." : "";
  isReadingFile=true;
  setUploadDisabled(true);
  setBanner("upload-error","");
  setBanner("upload-warning","");
  setBanner("upload-status","Reading "+file.name+"…","reading");
  try {
    const result=await extractDocument(file);
    if (readId!==activeReadId) return;
    $("refs").value=result.referencesText;
    update();
    const n=result.references.length;
    uploadMeta={fileName:result.fileName,edited:false};
    lastCrossCheck=result.crossCheck||null;
    if (n>0) {
      setBanner("upload-status","Found "+formatRefCount(n)+" in "+result.fileName);
      setBanner("upload-warning",[result.warning,extraFilesNote].filter(Boolean).join(" "));
    } else {
      setBanner("upload-status","");
      setBanner("upload-warning",[result.warning || "No references found in "+result.fileName+".",extraFilesNote].filter(Boolean).join(" "));
    }
    renderCrossCheck(lastCrossCheck);
  } catch (error) {
    if (readId!==activeReadId) return;
    $("upload-status").textContent=prevStatus;
    $("upload-status").className=prevStatusClass;
    $("upload-status").hidden=prevStatusHidden;
    setBanner("upload-warning",prevWarning);
    setBanner("upload-error",error?.message || "Could not read "+file.name+".");
  } finally {
    if (readId===activeReadId) {
      isReadingFile=false;
      setUploadDisabled(isChecking);
    }
    $("doc-file").value="";
  }
}
$("doc-file").addEventListener("change",event=>{
  const files=event.currentTarget.files;
  if (files?.length) processUploadedFile(files[0],files.length);
});
const hasDraggedFiles=event=>Array.from(event.dataTransfer?.types||[]).includes("Files");
const dropZone=$("drop-zone");
dropZone.addEventListener("dragenter",event=>{
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  dragDepth++;
  if (!isChecking && !isReadingFile) dropZone.classList.add("is-dragover");
});
dropZone.addEventListener("dragover",event=>{
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect=(isChecking || isReadingFile) ? "none" : "copy";
});
dropZone.addEventListener("dragleave",event=>{
  if (!hasDraggedFiles(event)) return;
  dragDepth=Math.max(0,dragDepth-1);
  if (dragDepth===0) dropZone.classList.remove("is-dragover");
});
dropZone.addEventListener("drop",event=>{
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  dragDepth=0;
  dropZone.classList.remove("is-dragover");
  const files=event.dataTransfer?.files;
  if (files?.length && !isChecking && !isReadingFile) {
    processUploadedFile(files[0],files.length);
  }
});
window.addEventListener("dragover",event=>{
  if (hasDraggedFiles(event)) event.preventDefault();
});
window.addEventListener("drop",event=>{
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  dragDepth=0;
  dropZone.classList.remove("is-dragover");
});
window.addEventListener("dragleave",event=>{
  if (!event.relatedTarget) {
    dragDepth=0;
    dropZone.classList.remove("is-dragover");
  }
});
$("refs").oninput=handleRefsEdited;
$("refs").addEventListener("paste",event=>{
  const plain=event.clipboardData?.getData("text/plain");
  const html=event.clipboardData?.getData("text/html");
  if (!html || !plain || !/\bDOI\b/i.test(plain)) return;
  // Inspect link destinations in an inert template. Only insert plain text.
  const template=document.createElement("template");
  template.innerHTML=html;
  const links=[...template.content.querySelectorAll("a[href]")].filter(link=>
    /^doi$/i.test(link.textContent.trim()) && /^https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\//i.test(link.href));
  const bareLabel=/\bDOI\b(?=[\s.·]*$)/gim;
  if (!links.length || plain.match(bareLabel)?.length!==links.length) return;
  let index=0;
  const expanded=plain.replace(bareLabel,()=>{
    const url=new URL(links[index++].href);
    return "DOI: "+url.pathname.slice(1);
  });
  event.preventDefault();
  const box=event.currentTarget;
  box.setRangeText(expanded,box.selectionStart,box.selectionEnd,"end");
  handleRefsEdited();
});
$("sample").onclick=()=>startAudit(true,$("sample"));
$("check").onclick=()=>startAudit(false,$("check"));
$("settings-link").onclick=()=>{$("settings").open=true;updateKeyIndicator()};
for (const [id,preset] of Object.entries(providers)) {
  add($("provider"),"option",preset.label).value=id;
}
function applyPreset() {
  resetProviderConsent();
  const preset=providers[$("provider").value];
  $("base-url").value=preset.base;
  $("model").value=preset.model;
  $("key").value="";
  updateKeyIndicator();
}
$("provider").value="gemini";
applyPreset();
$("provider").onchange=applyPreset;
$("base-url").addEventListener("input",resetProviderConsent);
$("key").addEventListener("input",()=>{
  resetProviderConsent();
  updateKeyIndicator();
});
$("settings").addEventListener("toggle",updateKeyIndicator);
window.addEventListener("pageshow",updateKeyIndicator);
$("config").onsubmit=e=>e.preventDefault();
$("clear-key").onclick=()=>{
  $("key").value="";
  updateKeyIndicator();
  resetProviderConsent();
};

async function startAudit(sample,trigger){
  if (!sample && !lines().length) return;
  if (!approvedSources) {
    let description="CiteCheck sends DOIs, arXiv IDs or titles to Crossref, OpenAlex, Semantic Scholar and Europe PMC as needed. Book searches may send titles and author names to Open Library.";
    if (unpaywallEnabled(EMAIL)) description+=" DOIs also go to Unpaywall for open-access links.";
    const {allowed,remembered}=await requestConsent({
      title:"Allow external reference lookups?",
      description,
      remember:"Allow reference lookups for the rest of this tab session",
      trigger
    });
    if (!allowed) return;
    approvedSources=remembered;
  }
  if (sample) {
    clearUploadState();
    $("refs").value=samples.join("\n");
  }
  await run(sample);
}

async function run(sample=false){
  const batch=lines();
  isChecking=true;
  showInputGuidance(batch.length);
  $("sample").disabled=$("check").disabled=$("refs").disabled=true;
  setUploadDisabled(true);
  $("export").hidden=true;
  $("export-status").textContent="";
  reportResults=new Array(batch.length);
  $("results").replaceChildren();
  const rows=batch.map((line,i)=>{
    const row=add($("results"),"li");
    add(row,"b",(i+1)+". "+line);
    add(row,"p","Queued for checking…").className="reference-progress";
    row.setAttribute("aria-busy","true");
    return row;
  });
  let next=0,done=0;
  $("status").textContent="Checking references · 0 of "+batch.length;
  async function worker(){
    while(next<batch.length){
      const i=next++;
      rows[i].querySelector(".reference-progress").textContent="Checking sources…";
      try {
        const result=await audit(batch[i],{sample});
        reportResults[i]=result;
        render(rows[i],i,result);
      }
      catch(error){
        rows[i].textContent=batch[i]+" — Check failed.";
        reportResults[i]={reference:{raw:batch[i]},verdict:"Check failed",evidence:[],differences:[]};
      }
      rows[i].removeAttribute("aria-busy");
      done++;
      const progress=done===batch.length ? "Verdicts" : "Checking references";
      $("status").textContent=progress+" · "+done+" of "+batch.length;
    }
  }
  await Promise.all(Array.from({length:5},worker));
  isChecking=false;
  $("sample").disabled=$("refs").disabled=false;
  setUploadDisabled(isReadingFile);
  $("export").hidden=false;
  update();
}
function render(row,i,result){
  const {reference:r,evidence,verdict,correct,differences,notes,confidence}=result;
  row.replaceChildren();
  const head=add(row,"div");head.className="bar";
  add(head,"b",(i+1)+". "+(r.title||r.doi||r.arxiv||r.raw));
  add(head,"em",verdict||"Insufficient evidence").dataset.tier=verdict;
  const found=evidence.filter(e=>e.status==="Found").map(e=>e.source);
  add(row,"p",[r.doi||r.arxiv,verdict && confidence+" confidence",found.join(", ")].filter(Boolean).join(" · "));
  if (!verdict) {
    const unavailable=evidence.some(e=>e.source!=="Unpaywall" && e.status==="Unavailable");
    add(row,"p",unavailable ? "Check your connection and retry." : "Check the DOI, arXiv ID or title and retry.");
  }
  if(verdict==="Preprint only") add(row,"p","The matched record is a preprint. No journal publication was confirmed for this ID.");
  if(differences.length) add(row,"p","Corrected "+differences.map(f=>f+" ("+r[f]+" → "+correct[f]+")").join(", "));
  for(const note of notes) add(row,"p",note);
  if(evidence.some(e=>e.saved)) add(row,"p","Saved sample records are available under Source evidence. The verdict uses live results.");
  const info=add(row,"details");
  add(info,"summary","Source evidence");
  add(info,"p",r.raw);
  for(const e of evidence){
    add(info,"p",[e.source,e.status,e.httpStatus===404 && "HTTP 404",e.failure,e.saved && "Saved sample record: "+e.savedStatus,e.retracted && "Retracted",e.title,e.author,e.year,e.venue,e.citations!=null && e.citations+" citations",e.access && "OA "+e.access].filter(Boolean).join(" · "));
    if(/^https:\/\//i.test(e.link||"")){const a=add(info,"a","Open access copy");a.href=e.link;a.rel="noreferrer"}
  }
  const button=add(row,"button","Explain verdict");
  const output=add(row,"p");
  output.setAttribute("role","status");
  output.className="explanation";
  button.onclick=async()=>{
    const key=$("key").value.trim();
    if(!key){$("settings").open=true;$("key").focus();return}
    const provider=$("provider").value;
    const base=$("base-url").value.trim();
    const model=$("model").value.trim();
    const {label}=providers[provider];
    if (!$("base-url").validity.valid || !$("model").validity.valid) {
      $("settings").open=true;
      $("advanced-settings").open=true;
      if (!$("config").reportValidity()) return;
    }
    try {
      const url=providerUrl(base);
      const destination=provider+" "+url.href;
      if (approvedProvider!==destination) {
        const {allowed,remembered}=await requestConsent({
          title:"Send verdict evidence to "+label+"?",
          description:"CiteCheck sends your API key and this verdict’s evidence to "+url.href+" to generate an explanation.",
          remember:"Don’t ask again for this provider during this session",
          trigger:button
        });
        if (!allowed) return;
        if ($("provider").value!==provider || $("base-url").value.trim()!==base || $("key").value.trim()!==key) return;
        if (remembered) approvedProvider=destination;
      }
      button.disabled=true;
      output.textContent="Writing explanation…";
      const prose=await explain({provider,base,key,model},{
        ...result, verdict:verdict || "Insufficient evidence"
      });
      output.textContent=label+" explanation · "+prose;
    } catch (error) {
      output.textContent=error.message;
    } finally {
      button.disabled=false;
    }
  };
}

function markdownReport() {
  const key=$("key").value.trim();
  const redact=value=>{
    let text=String(value);
    if(key) text=text.replaceAll(key,"[redacted]");
    return text.replace(/\b(?:AIza[\w-]{20,}|AQ\.[\w.-]{20,}|sk-[\w-]{20,}|gsk_[\w-]{20,}|otk_[\w-]{20,}|hf_[\w-]{20,})\b/g,"[key redacted]")
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,"[email redacted]")
      .replace(/(?:\+\d{1,3}[\s.-]?)?\(\d{3}\)\s*\d{3}[-.\s]\d{4}|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g,"[phone redacted]");
  };
  return "# CiteCheck report\n\n"+reportResults.map((result,i)=>{
    const confirmations=result.evidence.filter(e=>e.status==="Found")
      .map(e=>e.source+(e.saved ? " (saved sample record)" : ""));
    const pasted=redact(result.reference.raw).split(/\r?\n/).map(line=>"    "+line).join("\n");
    const correction=result.differences.map(field=>"- "+field+": "+redact(result.correct[field]));
    return [
      "## Reference "+(i+1), "", pasted, "",
      "**Verdict:** "+(result.verdict || "Insufficient evidence"),
      "**Sources that confirmed a record:** "+(confirmations.join(", ") || "None"),
      ...(correction.length ? ["","**Corrected metadata**",...correction] : []),
      ...(result.notes || []).map(note=>"- "+redact(note)),
      ...(result.evidence.some(e=>e.saved) ? ["","Saved sample records were available for reference. The verdict uses live results."] : [])
    ].join("\n");
  }).join("\n\n")+"\n";
}

$("copy-report").onclick=async()=>{
  try {
    await navigator.clipboard.writeText(markdownReport());
    $("export-status").textContent="Report copied.";
  } catch {
    $("export-status").textContent="Clipboard unavailable. Use Download .md.";
  }
};
$("download-report").onclick=()=>{
  const url=URL.createObjectURL(new Blob([markdownReport()],{type:"text/markdown;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;
  link.download="citecheck-report.md";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
};
