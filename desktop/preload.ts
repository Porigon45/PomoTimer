import { contextBridge, ipcRenderer } from "electron";
import type { Action, Args, DesktopBridge } from "./contracts";
const subscribe = <T>(channel:string,callback:(value:T)=>void) => {
  const listener=(_event:unknown,value:T)=>callback(value);
  ipcRenderer.on(channel,listener);
  return ()=>ipcRenderer.removeListener(channel,listener);
};
const bridge:DesktopBridge={
  invoke:(action:Action,args:Args<Action>)=>ipcRenderer.invoke("pomo:action",action,args),
  onAlarm:callback=>subscribe("pomo:alarm",callback),
  onChanged:callback=>subscribe("pomo:changed",callback),
  hide:()=>ipcRenderer.invoke("pomo:hide"),
  openDataFolder:()=>ipcRenderer.invoke("pomo:data-folder"),
  getMiniState:()=>ipcRenderer.invoke("pomo:mini-state"),
  toggleTimer:expected=>ipcRenderer.invoke("pomo:toggle-timer",expected),
  toggleMini:()=>ipcRenderer.invoke("pomo:toggle-mini"),
  hideMini:()=>ipcRenderer.invoke("pomo:hide-mini"),
  isMiniVisible:()=>ipcRenderer.invoke("pomo:mini-visible"),
  showMain:()=>ipcRenderer.invoke("pomo:show-main"),
  requestFinish:()=>ipcRenderer.invoke("pomo:request-finish"),
  onMiniVisibility:callback=>subscribe("pomo:mini-visibility",callback),
  onFinishRequested:callback=>subscribe("pomo:finish-requested",callback),
  onStarted:callback=>subscribe("pomo:started",callback),
};
contextBridge.exposeInMainWorld("pomo",bridge);
