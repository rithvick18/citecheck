import {Engine} from "./runtime/engine.js";

// The sample runtime owns validation, dispatch, action receipts and deadlines.
// Supply a deterministic routing policy in its chat slot. No provider sees an audit.
const routing = sample => ({
  async chat({messages,tools}) {
    const results=messages.filter(m=>m.role==="tool");
    const last=results.at(-1);
    let request=messages.findLast(m=>m.role==="user").content;
    if(last) {
      const data=JSON.parse(last.content);
      if(!last.name.startsWith("website_")) return {content:data.text,toolCalls:[]};
      if(data.status!=="succeeded") throw Error(data.error || "Action failed");
      request=JSON.stringify(data.result);
    }
    const names=tools.map(t=>t.function.name);
    const next=names.find(n=>n.startsWith("website_") && !last)
      || names.find(n=>["reference_parser","source_checker","verdict_writer"].includes(n));
    if(next==="website_lookup") request=JSON.stringify({reference:JSON.parse(request),sample});
    if(!next) return {content:request,toolCalls:[]};
    return {content:"",toolCalls:[{id:crypto.randomUUID(),type:"function",
      function:{name:next,arguments:JSON.stringify({request})}}]};
  }
});
export async function audit(line, {sample=false}={}) {
  const engine=new Engine({originUrl:new URL("./",import.meta.url).href});
  await engine.loadTop();
  engine.top.llm=routing(sample);
  return JSON.parse(await engine.run(line));
}
