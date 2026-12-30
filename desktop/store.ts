import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { requests, sessionSchema, settingsSchema, taskSchema, timerSchema, type Action, type Args, type Result, type State, type Timer, type Mode, type MiniSnapshot } from "./contracts";
import { elapsed } from "./timer-display";
import { taskTotals, syncStateSchema, type Records, type SyncState } from "./sync-data";
export { elapsed } from "./timer-display";
const persistedSchema = z.object({
  version: z.literal(1), tasks: z.array(taskSchema), sessions: z.array(sessionSchema),
  settings: settingsSchema, timer: timerSchema, nextTaskId: z.number().int().positive(),
  nextSessionId: z.number().int().positive(), lastAlarm: z.string().nullable(), lastActiveAt: z.number().nullable().default(null),
  sync: syncStateSchema.optional(),
});
type Persisted = z.infer<typeof persistedSchema>;
const idle = (mode: Mode = "focus", plannedSeconds = 1500, taskId: number|null = null): Timer =>
  ({ mode, taskId, plannedSeconds, status:"idle", accumulatedSeconds:0, segmentStartedAtMs:null, startedAtMs:null });
const iso = (ms: number|null) => ms == null ? null : new Date(ms).toISOString();
export const alarmKey = (t: Timer) => `${t.startedAtMs}-${t.plannedSeconds}`;
export class Store {
  private data: Persisted;
  constructor(private path: string, private now = () => Date.now()) {
    mkdirSync(dirname(path), {recursive:true});
    this.data = existsSync(path) ? persistedSchema.parse(JSON.parse(readFileSync(path,"utf8"))) :
      {version:1, tasks:[], sessions:[], settings:{focusMinutes:25,shortMinutes:5,longMinutes:15,sound:true,volume:100,windowsNotificationWhileMiniVisible:true},
      timer:idle(),nextTaskId:1,nextSessionId:1,lastAlarm:null,lastActiveAt:null};
    if (!existsSync(path)) this.save(this.data);
  }
  private save(next: Persisted) {
    const validated = persistedSchema.parse({...next,lastActiveAt:next.timer.status==="running"?this.now():null});
    writeFileSync(this.path+".tmp", JSON.stringify(validated,null,2), {encoding:"utf8", mode:0o600});
    renameSync(this.path+".tmp", this.path);
    this.data = validated;
  }
  state(): State {
    const {tasks,sessions,settings,timer} = this.data;
    const {segmentStartedAtMs,startedAtMs,...t}=timer;
    return structuredClone({
      tasks:taskTotals({tasks,sessions}),
      sessions:[...sessions].sort((a,b)=>b.endedAt.localeCompare(a.endedAt)||b.id-a.id),
      settings,timer:{...t,segmentStartedAt:iso(segmentStartedAtMs),startedAt:iso(startedAtMs)}
    });
  }
  syncData() {
    const { tasks, sessions, sync } = this.data;
    return structuredClone({ tasks, sessions, sync });
  }
  saveSync(sync: SyncState, records?: Records) {
    const next = { ...this.data, ...records, sync };
    if (records && next.timer.taskId !== null && !records.tasks.some(task => task.id === next.timer.taskId)) {
      if (next.timer.status !== "idle") return false;
      next.timer = { ...next.timer, taskId: null };
    }
    this.save(next);
    return true;
  }
  get timer(): Timer {return structuredClone(this.data.timer);}
  get settings() {return structuredClone(this.data.settings);}
  miniState(): MiniSnapshot {
    const timer=this.timer;
    return {timer, taskTitle:this.data.tasks.find(task=>task.id===timer.taskId)?.title??null};
  }
  takeAlarm(): boolean {
    const t=this.data.timer;
    if(t.status!=="running" || elapsed(t,this.now())<t.plannedSeconds || this.data.lastAlarm===alarmKey(t)) return false;
    this.save({...this.data,lastAlarm:alarmKey(t)}); return true;
  }
  checkpoint() {
    if(this.data.timer.status==="running" && this.now()-(this.data.lastActiveAt??0)>=15000)this.save(this.data);
  }
  recover() {
    if(this.data.timer.status==="running")this.pause(this.data.lastActiveAt??this.data.timer.segmentStartedAtMs??this.now());
  }
  pause(at = this.now()): boolean {
    const t=this.data.timer;
    if(t.status!=="running")return false;
    this.save({...this.data,timer:{...t,status:"paused",accumulatedSeconds:Math.min(864000,elapsed(t,at)),segmentStartedAtMs:null}});return true;
  }
  invoke<K extends Action>(action: K, args: Args<K>): Result<K> {
    return this.dispatch(action,args) as Result<K>;
  }
  dispatch(action: string, input: unknown): unknown {
    if(!Object.hasOwn(requests,action))throw new Error("Unknown action");
    if(action==="getState"){requests.getState.parse(input);return this.state();}
    const d=structuredClone(this.data), now=this.now(), stamp=new Date(now).toISOString();
    const getTask=(id:number)=>{const t=d.tasks.find(x=>x.id===id);if(!t)throw new Error("タスクが見つかりません");return t;};
    let result: {ok:true}|{id:number}={ok:true};
    switch(action) {
      case "addTask": {
        const a=requests.addTask.parse(input), id=d.nextTaskId++;
        d.tasks.push({...a,id,done:false,nextNote:"",createdAt:stamp,completedAt:null}); result={id};break;
      }
      case "updateTask": {
        const a=requests.updateTask.parse(input), t=getTask(a.id);
        Object.assign(t,a,{completedAt:a.done?(t.completedAt??stamp):null});break;
      }
      case "deleteTask": {
        const {id}=requests.deleteTask.parse(input);getTask(id);
        if(d.timer.taskId===id && d.timer.status!=="idle")throw new Error("作業中のタスクは削除できません");
        d.tasks=d.tasks.filter(t=>t.id!==id);if(d.timer.taskId===id)d.timer.taskId=null;break;
      }
      case "saveSettings":d.settings=requests.saveSettings.parse(input);break;
      case "saveTimer":{
        const {expected,...t}=requests.saveTimer.parse(input);
        if(expected && JSON.stringify(expected)!==JSON.stringify(d.timer))throw new Error("タイマーが変更されました。もう一度操作してください");
        if(t.taskId!==null)getTask(t.taskId);
        d.timer=t;break;
      }
      case "toggleTimer":{
        const {expected}=requests.toggleTimer.parse(input),t=d.timer;
        if(JSON.stringify(expected)!==JSON.stringify(t))throw new Error("タイマーが変更されました。もう一度操作してください");
        d.timer=t.status==="running"
          ? {...t,status:"paused",accumulatedSeconds:Math.min(864000,elapsed(t,now)),segmentStartedAtMs:null}
          : {...t,status:"running",segmentStartedAtMs:now,startedAtMs:t.startedAtMs??now};
        break;
      }
      case "finishSession":{
        const a=requests.finishSession.parse(input);
        const timer=d.timer;
        if(a.expected&&JSON.stringify(a.expected)!==JSON.stringify(timer))throw new Error("タイマーが変更されました。もう一度操作してください");
        if(timer.status==="idle" || timer.startedAtMs!==a.startedAtMs || timer.mode!==a.mode || timer.taskId!==a.taskId)
          throw new Error("タイマーが更新済みです。再読み込みしてください");
        const t=a.taskId===null?null:getTask(a.taskId);
        if(t){t.nextNote=a.nextNote;if(a.markTaskDone){t.done=true;t.completedAt??=stamp;}}
        const id=d.nextSessionId++;
        d.sessions.push({id,taskId:a.taskId,taskTitle:t?.title??"",category:t?.category??"その他",
          mode:a.mode,plannedSeconds:a.plannedSeconds,actualSeconds:a.actualSeconds,startedAt:new Date(a.startedAtMs).toISOString(),endedAt:stamp,note:a.note});
        d.timer=idle(a.nextMode,a.nextPlannedSeconds,a.markTaskDone?null:a.taskId);result={id};break;
      }
      case "addManualSession":{
        const a=requests.addManualSession.parse(input),t=a.taskId===null?null:getTask(a.taskId);
        const taskTitle=t?.title??a.title;if(!taskTitle)throw new Error("タスク名を入力してください");
        const id=d.nextSessionId++;
        d.sessions.push({id,taskId:a.taskId,taskTitle,category:t?.category??a.category,mode:"focus",plannedSeconds:d.settings.focusMinutes*60,
          actualSeconds:a.minutes*60,startedAt:new Date(now-a.minutes*60000).toISOString(),endedAt:stamp,note:a.note});
        result={id};break;
      }
      case "deleteSession":{
        const {id}=requests.deleteSession.parse(input);d.sessions=d.sessions.filter(s=>s.id!==id);break;
      }
      default:throw new Error("Unknown action");
    }
    this.save(d);return result;
  }
}
