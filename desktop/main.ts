import { app, BrowserWindow, ipcMain, Menu, Notification, Tray, nativeImage, powerMonitor, shell, dialog } from "electron";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Store, elapsed } from "./store";
import { createApi } from "./http";
import type { Server } from "node:http";

app.setName("PomoTimer");
app.setAppUserModelId("com.porigon45.pomotimer");
app.commandLine.appendSwitch("autoplay-policy","no-user-gesture-required");
let win:BrowserWindow|null=null, tray:Tray|null=null, store:Store, server:Server|null=null;
let quitting=false, interval:ReturnType<typeof setInterval>|null=null;
let lastNotification:Notification|null=null;
const changed=()=>{if(win&&!win.isDestroyed())win.webContents.send("pomo:changed");};
const show=()=>{if(win&&!win.isDestroyed()){win.show();win.restore();win.focus();}};
const pause=()=>{if(store?.pause())changed();};
function makeWindow(){
  win=new BrowserWindow({width:650,height:850,minWidth:410,minHeight:430,show:false,autoHideMenuBar:true,
    title:"PomoTimer",backgroundColor:"#ba4949",icon:join(__dirname,"renderer","icon.png"),
    webPreferences:{preload:join(__dirname,"preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate",e=>e.preventDefault());
  win.on("ready-to-show",()=>win?.show());
  win.on("close",e=>{if(!quitting){e.preventDefault();win?.hide();}});
  win.on("query-session-end",()=>pause());
  win.on("closed",()=>{win=null;});
  void win.loadFile(join(__dirname,"renderer","index.html"));
}
function trayMenu(){
  if(!tray)return;
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:"PomoTimer を開く",click:show},
    {label:"データフォルダを開く",click:()=>void shell.openPath(app.getPath("userData"))},
    {label:"Windows起動時に開始",type:"checkbox",checked:app.getLoginItemSettings().openAtLogin,click:item=>{
      app.setLoginItemSettings({openAtLogin:item.checked});trayMenu();
    }},
    {type:"separator"},{label:"終了（計測は一時停止）",click:()=>app.quit()}
  ]));
}
function tick(){
  if(!store)return;
  store.checkpoint();
  const t=store.timer, remaining=t.plannedSeconds-elapsed(t);
  if(t.status==="running"||t.status==="paused"){
    const sec=Math.floor(Math.abs(remaining)),str=`${remaining<0?"+":""}${Math.floor(sec/60)}:${String(sec%60).padStart(2,"0")}`;
    tray?.setToolTip(`PomoTimer | ${str}${t.status==="paused"?" (一時停止)":""}`);
  }else tray?.setToolTip("PomoTimer");
  if(!store.takeAlarm())return;
  if(store.settings.sound&&store.settings.volume>0)win?.webContents.send("pomo:alarm",store.settings.volume);
  if(Notification.isSupported()){
    lastNotification=new Notification({title:"PomoTimer",body:t.mode==="focus"?"予定時間に到達しました。超過時間も記録します。":"休憩の予定時間が終了しました。",silent:true});
    lastNotification.on("click",show);lastNotification.show();
  }
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
  app.on("second-instance",show);
  app.whenReady().then(()=>{
    const data=app.getPath("userData");
    store=new Store(join(data,"state.json"));
    // 前回の異常終了で走行状態が残っていた場合は一時停止する。
    // 15秒間隔の保存時刻を使い、停止中の時間を集計しない。
    store.recover();
    const keyPath=join(data,"api-key.txt");
    if(!existsSync(keyPath))writeFileSync(keyPath,randomBytes(32).toString("hex")+"\n",{mode:0o600});
    const key=readFileSync(keyPath,"utf8").trim();
    ipcMain.handle("pomo:action",(event,action:string,args:unknown)=>{
      if(event.sender!==win?.webContents)throw new Error("Unauthorized renderer");
      return store.dispatch(action,args);
    });
    ipcMain.handle("pomo:hide",()=>win?.hide());
    ipcMain.handle("pomo:data-folder",()=>shell.openPath(data));
    makeWindow();
    tray=new Tray(nativeImage.createFromPath(join(__dirname,"renderer","icon.png")));
    tray.on("click",show);trayMenu();
    interval=setInterval(()=>{try{tick();}catch(error){console.error("Timer check failed",error);}},500);
    powerMonitor.on("suspend",pause);
    powerMonitor.on("shutdown",pause);
    server=createApi(store,key,changed);
    server.on("error",error=>dialog.showErrorBox("PomoTimer API",`APIを起動できませんでした。タイマーは引き続き利用できます。\n${error.message}`));
    server.listen(47831,"127.0.0.1");
  }).catch(error=>{dialog.showErrorBox("PomoTimer 起動エラー",String(error));app.quit();});
}
app.on("before-quit",()=>{quitting=true;pause();if(interval)clearInterval(interval);server?.close();tray?.destroy();});
app.on("window-all-closed",()=>{if(quitting)app.quit();});
app.on("activate",show);
