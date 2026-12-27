import {parse, lookup, classify} from "./script.js";
let saved;
const cache = new Map();
export function registerActions(actions) {
  function add(name,description,run) {
    actions.register({name,description,effect:"read",
      inputSchema:{type:"object",properties:{request:{type:"string"}},required:["request"],additionalProperties:false},
      execute:({request})=>run(request)});
  }
  add("parse","Extract the identifiers and metadata in a single citation.",parse);
  add("lookup","Check the parsed citation JSON against bibliographic indexes.",async request=>{
    const input=JSON.parse(request);
    if(input.sample===true) saved ??= fetch("./samples.json").then(r=>r.json()).catch(()=>({}));
    return lookup(input.reference || input,input.sample===true ? await saved : {},{cache});
  });
  add("classify","Compare the evidence JSON and return a deterministic verdict.",request=>classify(JSON.parse(request)));
}
