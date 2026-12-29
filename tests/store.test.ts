import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {join} from "node:path";
import {Store,elapsed} from "../desktop/store";
import {createApi} from "../desktop/http";

test("予定時間超過、休止、完了、再起動後の集計", ()=>{
  const dir=mkdtempSync(join(tmpdir(),"pomo-"));let now=1700000000000;
  try{
    const file=join(dir,"state.json"), s=new Store(file,()=>now);
    const {id}=s.invoke("addTask",{title:"実験",category:"研究",estimateMinutes:25});
    s.invoke("saveTimer",{mode:"focus",taskId:id,status:"running",accumulatedSeconds:0,segmentStartedAtMs:now,plannedSeconds:1500,startedAtMs:now});
    const start=now;now+=1500000;assert.equal(s.takeAlarm(),true);assert.equal(s.takeAlarm(),false);
    now+=120000;assert.equal(elapsed(s.timer,now),1620);
    assert.equal(s.pause(),true);now+=300000;assert.equal(elapsed(s.timer,now),1620);
    s.invoke("saveTimer",{...s.timer,status:"running",segmentStartedAtMs:now});now+=60000;
    assert.equal(s.takeAlarm(),false);
    const args={taskId:id,mode:"focus" as const,plannedSeconds:1500,actualSeconds:1680,startedAtMs:start,note:"完了",markTaskDone:true,nextMode:"short" as const,nextPlannedSeconds:300};
    s.invoke("finishSession",args);assert.throws(()=>s.invoke("finishSession",args));
    const state=new Store(file,()=>now).state();assert.equal(state.tasks[0].actualSeconds,1680);assert.equal(state.tasks[0].done,true);
    assert.equal(state.sessions.length,1);assert.equal(state.timer.status,"idle");
    assert.equal(state.timer.mode,"short");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("認証API、タスク登録・部分更新・エラー・集計",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"pomo-"));const s=new Store(join(dir,"state.json")), key="a".repeat(64);
  let changes=0;const server=createApi(s,key,()=>changes++);
  try{
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const addr=server.address();assert.ok(addr&&typeof addr==="object");
    const base="http://127.0.0.1:"+addr.port+"/api";
    const headers={Authorization:"Bearer "+key,"Content-Type":"application/json"};
    assert.equal((await fetch(base+"/tasks")).status,401);
    assert.equal((await fetch(base+"/tasks",{method:"POST",headers,body:JSON.stringify({title:""})})).status,400);
    const result=await fetch(base+"/tasks",{method:"POST",headers,body:JSON.stringify({title:"論文",estimateMinutes:30,category:"研究"})});
    assert.equal(result.status,201);const {id}=await result.json();
    s.invoke("addManualSession",{taskId:id,minutes:45});
    assert.equal((await fetch(base+"/tasks/"+id,{method:"PATCH",headers,body:JSON.stringify({done:true})})).status,200);
    const state=await(await fetch(base+"/statistics",{headers})).json();
    assert.equal(state.categories[0].estimatedRatio,1.5);assert.equal(state.totalFocusSeconds,2700);assert.equal(changes,2);
    assert.equal((await fetch(base+"/tasks/999",{method:"PATCH",headers,body:"{}"})).status,404);
    assert.equal((await fetch(base+"/tasks/"+id,{method:"PATCH",headers,body:JSON.stringify({id:999})})).status,400);
  }finally{
    await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});
  }
});

test("異常終了後は保存済み時刻までの計測を復元する",()=>{
  const dir=mkdtempSync(join(tmpdir(),"pomo-"));let now=1700000000000;
  try{
    const file=join(dir,"state.json"),s=new Store(file,()=>now);
    s.invoke("saveTimer",{mode:"focus",taskId:null,status:"running",accumulatedSeconds:0,segmentStartedAtMs:now,plannedSeconds:1500,startedAtMs:now});
    now+=15000;s.checkpoint();now+=1000000;
    const after=new Store(file,()=>now);after.recover();
    assert.equal(after.timer.status,"paused");assert.equal(after.timer.accumulatedSeconds,15);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("2つの画面が同じタイマーを操作し、古い状態による上書きを防ぐ",()=>{
  const dir=mkdtempSync(join(tmpdir(),"pomo-"));let now=1700000000000;
  try{
    const s=new Store(join(dir,"state.json"),()=>now);
    const {id}=s.invoke("addTask",{title:"論文を読む",category:"研究"});
    s.invoke("saveTimer",{...s.timer,taskId:id,expected:s.timer});
    const idle=s.miniState();
    assert.equal(idle.taskTitle,"論文を読む");
    s.invoke("toggleTimer",{expected:idle.timer});
    assert.equal(s.timer.status,"running");
    const running=s.miniState().timer;
    assert.throws(()=>s.invoke("toggleTimer",{expected:idle.timer}));
    assert.throws(()=>s.invoke("saveTimer",{...idle.timer,expected:idle.timer}));
    now+=12000;s.invoke("toggleTimer",{expected:running});
    assert.equal(s.timer.status,"paused");assert.equal(s.timer.accumulatedSeconds,12);
    now+=15000;
    s.invoke("toggleTimer",{expected:s.miniState().timer});
    now+=18000;assert.equal(elapsed(s.timer,now),30);
    s.invoke("finishSession",{taskId:id,mode:"focus",plannedSeconds:1500,actualSeconds:30,
      startedAtMs:s.timer.startedAtMs!,nextMode:"short",nextPlannedSeconds:300,expected:s.timer});
    assert.equal(s.miniState().timer.status,"idle");assert.equal(s.state().sessions.length,1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
