import { app, BrowserWindow, ipcMain, Menu, Notification, Tray, nativeImage, powerMonitor, shell, dialog, screen, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Store } from "./store";
import { timerDisplay } from "./timer-display";
import { shouldShowWindowsNotification } from "./notifications";
import { createApi } from "./http";
import { CloudSync, cloudConfigSchema } from "./cloud-sync";
import type { ConflictChoice } from "./sync-data";
import type { Server } from "node:http";

const appId="com.porigon45.pomotimer";
app.setName("PomoTimer");
app.setAppUserModelId(appId);
app.commandLine.appendSwitch("autoplay-policy","no-user-gesture-required");
let win:BrowserWindow|null=null, mini:BrowserWindow|null=null, tray:Tray|null=null, store:Store, server:Server|null=null;
let quitting=false, interval:ReturnType<typeof setInterval>|null=null;
let miniWanted=false, miniReady=false;
let lastNotification:Notification|null=null;
let cloudSync:CloudSync|null=null, cloudPoll:ReturnType<typeof setInterval>|undefined;
let cloudTimer:ReturnType<typeof setTimeout>|undefined, cloudStatus="未同期";
const iconPath=join(__dirname,"renderer","icon.png");
const windowsIconPath=join(__dirname,"renderer","icon.ico");
const rendererPath=join(__dirname,"renderer","index.html");
const webPreferences={preload:join(__dirname,"preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false};
function send(window:BrowserWindow|null,channel:string,...args:unknown[]){
  if(window&&!window.isDestroyed()&&!window.webContents.isDestroyed())window.webContents.send(channel,...args);
}
function authorize(event:IpcMainInvokeEvent,allowed:"main"|"mini"|"both"){
  if((allowed!=="mini"&&event.sender===win?.webContents)||(allowed!=="main"&&event.sender===mini?.webContents))return;
  throw new Error("Unauthorized renderer");
}
const show=()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();}};
function nativeProgress(){
  if(!store)return;
  const t=store.timer,d=timerDisplay(t);
  if(win&&!win.isDestroyed()&&process.platform==="win32")
    win.setProgressBar(d.taskbarProgress,{mode:d.taskbarMode});
  tray?.setToolTip(t.status==="idle"?"PomoTimer":`PomoTimer | ${d.clock}${t.status==="paused"?" (一時停止)":""}`);
}
const changed=()=>{send(win,"pomo:changed");send(mini,"pomo:changed");nativeProgress();};
const pause=()=>{if(store?.pause())changed();};
async function syncCloud(choice?:ConflictChoice){
  if(!cloudSync||quitting)return;
  try{cloudStatus=await cloudSync.run(choice);}
  catch{cloudStatus="接続できませんでした。次回に再試行します";}
  trayMenu();
}
function queueCloud(){
  if(!cloudSync||quitting)return;
  clearTimeout(cloudTimer);
  cloudTimer=setTimeout(()=>void syncCloud(),5000);
}
async function resolveCloudConflict(){
  const {response}=await dialog.showMessageBox({
    type:"question", title:"Neon同期", message:cloudStatus,
    detail:"競合している項目で採用する値を選択してください。競合していない変更は両方を反映します。",
    buttons:["後で決める","このPCの値を使う","Neonの値を使う"], cancelId:0, defaultId:0,
  });
  if(response!==0)await syncCloud(response===1?"desktop":"cloud");
}
function secureWindow(window:BrowserWindow){
  window.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  window.webContents.on("will-navigate",e=>e.preventDefault());
}
function makeWindow(){
  win=new BrowserWindow({width:650,height:850,minWidth:410,minHeight:430,show:false,autoHideMenuBar:true,
    title:"PomoTimer",backgroundColor:"#ba4949",icon:iconPath,webPreferences});
  if(process.platform==="win32"&&process.defaultApp){
    win.setAppDetails({
      appId,
      appIconPath:windowsIconPath,
      relaunchCommand:`"${process.execPath}" "${app.getAppPath()}"`,
      relaunchDisplayName:"PomoTimer",
    });
  }
  secureWindow(win);
  win.on("ready-to-show",()=>{win?.show();nativeProgress();});
  win.on("restore",nativeProgress);
  win.on("close",e=>{if(!quitting){e.preventDefault();win?.hide();}});
  win.on("query-session-end",()=>pause());
  win.on("closed",()=>{win=null;});
  void win.loadFile(rendererPath);
}

function miniVisibilityChanged(){
  send(win,"pomo:mini-visibility",miniWanted);
  if(!quitting)trayMenu();
}
function repositionIfNeeded(window:BrowserWindow){
  const bounds=window.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
  const x=Math.max(area.x,Math.min(bounds.x,area.x+area.width-bounds.width));
  const y=Math.max(area.y,Math.min(bounds.y,area.y+area.height-bounds.height));
  if(x!==bounds.x||y!==bounds.y)window.setPosition(x,y);
}
function makeMini(){
  const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width=284,height=120;
  miniReady=false;
  const window=new BrowserWindow({width,height,x:area.x+Math.max(0,area.width-width-16),y:area.y+Math.max(0,area.height-height-16),
    show:false,frame:false,alwaysOnTop:true,skipTaskbar:true,resizable:false,minimizable:false,maximizable:false,fullscreenable:false,
    title:"PomoTimer ミニタイマー",backgroundColor:"#ba4949",icon:iconPath,webPreferences});
  mini=window;secureWindow(window);
  window.on("ready-to-show",()=>{
    if(mini!==window)return;
    miniReady=true;
    if(miniWanted){repositionIfNeeded(window);window.showInactive();}
  });
  window.on("close",e=>{if(!quitting){e.preventDefault();hideMini();}});
  window.on("closed",()=>{if(mini===window){mini=null;miniReady=false;miniWanted=false;miniVisibilityChanged();}});
  void window.loadFile(rendererPath,{query:{view:"mini"}}).catch(error=>{
    console.error("Mini timer failed to load",error);
    if(mini===window&&!window.isDestroyed())window.destroy();
  });
}
function showMini(){
  miniWanted=true;
  if(!mini||mini.isDestroyed())makeMini();
  else if(miniReady){repositionIfNeeded(mini);mini.showInactive();send(mini,"pomo:changed");}
  miniVisibilityChanged();
}
function hideMini(){
  miniWanted=false;
  mini?.hide();
  miniVisibilityChanged();
}
function toggleMini(){
  if(miniWanted)hideMini();else showMini();
  return miniWanted;
}
function trayMenu(){
  if(!tray||tray.isDestroyed())return;
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:"PomoTimer を開く",click:show},
    {label:"ミニタイマー",type:"checkbox",checked:miniWanted,click:toggleMini},
    {label:"データフォルダを開く",click:()=>void shell.openPath(app.getPath("userData"))},
    ...(cloudSync?[
      {label:`Neon: ${cloudStatus}`,enabled:false},
      {label:"Neonと今すぐ同期",click:()=>void syncCloud()},
      ...(cloudStatus.startsWith("競合")?[{label:"同期の競合を解決",click:()=>void resolveCloudConflict()}]:[]),
    ]:[]),
    {label:"Windows起動時に開始",type:"checkbox",checked:app.getLoginItemSettings().openAtLogin,click:item=>{
      app.setLoginItemSettings({openAtLogin:item.checked});trayMenu();
    }},
    {type:"separator"},{label:"終了（計測は一時停止）",click:()=>app.quit()}
  ]));
}
function tick(){
  if(!store)return;
  store.checkpoint();
  const t=store.timer;
  nativeProgress();
  if(!store.takeAlarm())return;
  const settings=store.settings;
  if(settings.sound&&settings.volume>0)send(win,"pomo:alarm",settings.volume);
  const miniVisible=!!mini&&!mini.isDestroyed()&&mini.isVisible();
  if(shouldShowWindowsNotification(settings,miniVisible)&&Notification.isSupported()){
    lastNotification=new Notification({title:"PomoTimer",body:t.mode==="focus"?"予定時間に到達しました。超過時間も記録します。":"休憩の予定時間が終了しました。",silent:true});
    lastNotification.on("click",show);lastNotification.show();
  }
}
function toggleTimer(expected:unknown){
  const wasIdle=store.timer.status==="idle";
  store.dispatch("toggleTimer",{expected});
  changed();
  if(wasIdle&&store.settings.sound&&store.settings.volume>0)send(win,"pomo:started",store.settings.volume);
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
  app.on("second-instance",show);
  app.whenReady().then(()=>{
    const data=app.getPath("userData");
    store=new Store(join(data,"state.json"));
    store.recover();
    const cloudPath=join(data,"neon-sync.json");
    if(existsSync(cloudPath)){
      try{cloudSync=new CloudSync(store,cloudConfigSchema.parse(JSON.parse(readFileSync(cloudPath,"utf8"))),changed);}
      catch{dialog.showErrorBox("PomoTimer Neon同期","neon-sync.json の設定を確認してください。タイマーは引き続き使えます。");}
    }
    const keyPath=join(data,"api-key.txt");
    if(!existsSync(keyPath))writeFileSync(keyPath,randomBytes(32).toString("hex")+"\n",{mode:0o600});
    const key=readFileSync(keyPath,"utf8").trim();
    ipcMain.handle("pomo:action",(event,action:string,args:unknown)=>{
      authorize(event,"main");
      const result=store.dispatch(action,args);
      if(action!=="getState")changed();
      if(["addTask","updateTask","deleteTask","finishSession","addManualSession","deleteSession"].includes(action))queueCloud();
      return result;
    });
    ipcMain.handle("pomo:hide",event=>{authorize(event,"main");win?.hide();});
    ipcMain.handle("pomo:data-folder",event=>{authorize(event,"main");return shell.openPath(data);});
    ipcMain.handle("pomo:mini-state",event=>{authorize(event,"mini");return store.miniState();});
    ipcMain.handle("pomo:toggle-timer",(event,expected:unknown)=>{authorize(event,"both");toggleTimer(expected);});
    ipcMain.handle("pomo:toggle-mini",event=>{authorize(event,"main");return toggleMini();});
    ipcMain.handle("pomo:hide-mini",event=>{authorize(event,"mini");hideMini();});
    ipcMain.handle("pomo:mini-visible",event=>{authorize(event,"main");return miniWanted;});
    ipcMain.handle("pomo:show-main",event=>{authorize(event,"mini");show();});
    ipcMain.handle("pomo:request-finish",event=>{
      authorize(event,"mini");
      if(timerDisplay(store.timer).elapsedSeconds<1||store.timer.status==="idle")return;
      show();send(win,"pomo:finish-requested");
    });
    makeWindow();
    tray=new Tray(nativeImage.createFromPath(iconPath));
    tray.on("click",show);trayMenu();
    interval=setInterval(()=>{try{tick();}catch(error){console.error("Timer check failed",error);}},500);
    powerMonitor.on("suspend",pause);
    powerMonitor.on("shutdown",pause);
    powerMonitor.on("resume",()=>void syncCloud());
    if(cloudSync){
      cloudPoll=setInterval(()=>void syncCloud(),15*60*1000);
      void syncCloud();
    }
    server=createApi(store,key,()=>{changed();queueCloud();});
    server.on("error",error=>dialog.showErrorBox("PomoTimer API",`APIを起動できませんでした。タイマーは引き続き利用できます。\n${error.message}`));
    server.listen(47831,"127.0.0.1");
  }).catch(error=>{dialog.showErrorBox("PomoTimer 起動エラー",String(error));app.quit();});
}
app.on("before-quit",()=>{quitting=true;pause();if(interval)clearInterval(interval);clearInterval(cloudPoll);clearTimeout(cloudTimer);server?.close();tray?.destroy();});
app.on("window-all-closed",()=>{if(quitting)app.quit();});
app.on("activate",show);
