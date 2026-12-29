import { contextBridge, ipcRenderer } from "electron";
import type { Action, Args, DesktopBridge } from "./contracts";
const bridge:DesktopBridge={
  invoke:(action:Action,args:Args<Action>)=>ipcRenderer.invoke("pomo:action",action,args),
  onAlarm(callback){const listener=(_event:unknown,volume:number)=>callback(volume);ipcRenderer.on("pomo:alarm",listener);return ()=>ipcRenderer.removeListener("pomo:alarm",listener);},
  onChanged(callback){const listener=()=>callback();ipcRenderer.on("pomo:changed",listener);return ()=>ipcRenderer.removeListener("pomo:changed",listener);},
  hide:()=>ipcRenderer.invoke("pomo:hide"),
  openDataFolder:()=>ipcRenderer.invoke("pomo:data-folder"),
};
contextBridge.exposeInMainWorld("pomo",bridge);
