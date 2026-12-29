import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Timer } from "../../desktop/contracts";
import { timerDisplay } from "../../desktop/timer-display";
import "./mini.css";

const MODE = {
  focus: {label: "集中", color: "#a83e40"},
  short: {label: "短い休憩", color: "#2c7176"},
  long: {label: "長い休憩", color: "#356487"},
};
export function MiniTimer(){
  const queryClient=useQueryClient();
  const query=useQuery({queryKey:["mini"],queryFn:()=>window.pomo.getMiniState()});
  const [now,setNow]=useState(Date.now);
  const [error,setError]=useState("");
  useEffect(()=>window.pomo.onChanged(()=>{
    setNow(Date.now());void queryClient.invalidateQueries({queryKey:["mini"]});
  }),[queryClient]);
  const timer=query.data?.timer;
  useEffect(()=>{
    if(timer?.status!=="running")return;
    setNow(Date.now());
    const id=window.setInterval(()=>setNow(Date.now()),200);
    return ()=>window.clearInterval(id);
  },[timer?.status,timer?.segmentStartedAtMs]);
  const toggle=useMutation({
    mutationFn:(expected:Timer)=>window.pomo.toggleTimer(expected),
    onSuccess:()=>{setError("");setNow(Date.now());return queryClient.invalidateQueries({queryKey:["mini"]});},
    onError:()=>{setError("もう一度操作してください");void queryClient.invalidateQueries({queryKey:["mini"]});}
  });
  const display=timer?timerDisplay(timer,now):null;
  const mode=timer?MODE[timer.mode]:MODE.focus;
  const caption=timer?.mode==="focus"?(query.data?.taskTitle??"タスク未選択"):mode.label;
  const control=timer?.status==="running"?"一時停止":timer?.status==="paused"?"再開":"開始";
  const status=error||(query.error?"読み込みに失敗":!timer?"読み込み中…":timer.status==="paused"?(display?.overtime?"一時停止・超過":"一時停止"):display?.overtime?"予定時間を超過":timer.status==="running"?mode.label+"中":"待機中");
  const canFinish=!!timer&&!!display&&timer.status!=="idle"&&display.elapsedSeconds>=1;
  const requestFinish=()=>{void window.pomo.requestFinish().catch(()=>setError("記録画面を開けませんでした"));};
  return <div className="mini-card" style={{backgroundColor:mode.color}}>
    <div className="mini-top">
      <div className="mini-drag" title={caption}>
        <span className="mini-grip" aria-hidden="true">⋮⋮</span>
        <span className="mini-task">{caption}</span>
      </div>
      <button type="button" className="mini-icon" title="メイン画面を開く" aria-label="メイン画面を開く" onClick={()=>void window.pomo.showMain()}>↗</button>
      <button type="button" className="mini-icon" title="ミニタイマーを隠す" aria-label="ミニタイマーを隠す" onClick={()=>void window.pomo.hideMini()}>×</button>
    </div>
    <div className="mini-middle">
      <div className={"mini-clock"+(display?.overtime?" mini-over":"")} style={display&&display.clock.length>7?{fontSize:22}:undefined} aria-label={display?.overtime?"超過時間":"残り時間"}>{display?.clock??"--:--"}</div>
      <div className="mini-buttons">
        <button type="button" className="mini-control" disabled={!timer||toggle.isPending} onClick={()=>timer&&toggle.mutate(timer)}>{control}</button>
        <button type="button" className="mini-finish" title="メイン画面で終了して記録" disabled={!canFinish||toggle.isPending} onClick={requestFinish}>記録</button>
      </div>
    </div>
    <div className="mini-status" title={status}>{status}</div>
    <div className="mini-track" role="progressbar" aria-label="予定時間の進捗" aria-valuenow={Math.round((display?.progress??0)*100)} aria-valuemin={0} aria-valuemax={100}>
      <div style={{width:`${(display?.progress??0)*100}%`,backgroundColor:display?.overtime?"#ffd166":timer?.status==="paused"?"#f7c56a":"#fff"}}/>
    </div>
  </div>;
}
