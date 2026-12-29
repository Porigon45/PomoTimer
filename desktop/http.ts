import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { ZodError } from "zod";
import type { Store } from "./store";

function authorized(header:string|undefined,key:string) {
  const given=Buffer.from(header??""), expected=Buffer.from("Bearer "+key);
  return given.length===expected.length&&timingSafeEqual(given,expected);
}
async function body(req:IncomingMessage):Promise<unknown>{
  if(!req.headers["content-type"]?.startsWith("application/json"))throw new Error("Content-Type must be application/json");
  let text="";
  for await(const chunk of req){text+=chunk.toString();if(Buffer.byteLength(text)>16384)throw new Error("Request too large");}
  return JSON.parse(text);
}
function json(res:ServerResponse, code:number, value:unknown) {
  res.writeHead(code,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(value));
}
export function createApi(store:Store,key:string,onChange:()=>void=()=>{}) {
  if(key.length<32) throw new Error("API key too short");
  const server=createServer(async(req,res)=>{
    if(!authorized(req.headers.authorization,key)){json(res,401,{error:"Unauthorized"});return;}
    try{
      const url=new URL(req.url??"/","http://127.0.0.1");
      const path=url.pathname, method=req.method;
      if(method==="GET"){
        const state=store.state();
        if(path==="/api/health")return json(res,200,{ok:true,version:1});
        if(path==="/api/tasks")return json(res,200,{tasks:state.tasks});
        if(path==="/api/sessions"){
          const from=url.searchParams.get("from"), to=url.searchParams.get("to");
          const parse=(x:string|null)=>x===null?null:Date.parse(x);
          const lo=parse(from),hi=parse(to);
          if((lo!==null&&!Number.isFinite(lo))||(hi!==null&&!Number.isFinite(hi)))throw new Error("Invalid date");
          return json(res,200,{sessions:state.sessions.filter(s=>(lo===null||Date.parse(s.endedAt)>=lo)&&(hi===null||Date.parse(s.endedAt)<hi))});
        }
        if(path==="/api/statistics"){
          const cats=new Map<string,{category:string; completedTasks:number; actualSeconds:number; estimateMinutes:number; estimatedActualSeconds:number}>();
          for(const t of state.tasks.filter(t=>t.done)){
            const c=cats.get(t.category)??{category:t.category,completedTasks:0,actualSeconds:0,estimateMinutes:0,estimatedActualSeconds:0};
            c.completedTasks++;c.actualSeconds+=t.actualSeconds;
            if(t.estimateMinutes!==null){c.estimateMinutes+=t.estimateMinutes;c.estimatedActualSeconds+=t.actualSeconds;}
            cats.set(t.category,c);
          }
          return json(res,200,{categories:[...cats.values()].map(c=>({...c,averageActualMinutes:c.actualSeconds/60/c.completedTasks,
            estimatedRatio:c.estimateMinutes?c.estimatedActualSeconds/60/c.estimateMinutes:null})),totalFocusSeconds:state.sessions.filter(s=>s.mode==="focus").reduce((a,s)=>a+s.actualSeconds,0)});
        }
        if(path==="/api/state")return json(res,200,state);
      }
      if(method==="POST"&&path==="/api/tasks"){
        const result=store.dispatch("addTask",await body(req));onChange();return json(res,201,result);
      }
      const match=path.match(/^\/api\/tasks\/(\d+)$/);
      if(method==="PATCH"&&match){
        const id=Number(match[1]), patch=await body(req);
        if(!patch||typeof patch!=="object"||Array.isArray(patch))throw new Error("Invalid patch");
        if(Object.keys(patch).some(k=>!["title","category","estimateMinutes","done","nextNote"].includes(k)))throw new Error("Unknown field");
        const t=store.state().tasks.find(t=>t.id===id);
        if(!t)return json(res,404,{error:"Task not found"});
        const result=store.dispatch("updateTask",{...t,...patch,id});onChange();return json(res,200,result);
      }
      json(res,404,{error:"Not found"});
    }catch(error){
      json(res,400,{error:error instanceof ZodError?error.issues.map(i=>i.message).join("; "):error instanceof Error?error.message:"Invalid request"});
    }
  });
  server.requestTimeout=10000;server.headersTimeout=5000;
  return server;
}
