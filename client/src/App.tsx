import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";


type State = ApiResponse<typeof api, "getState">;
type Task = State["tasks"][number];
type Session = State["sessions"][number];
type Mode = "focus" | "short" | "long";

interface TimerLocal {
  mode: Mode;
  taskId: number | null;
  status: "idle" | "running" | "paused";
  accumulatedSeconds: number;
  segmentStartedAtMs: number | null;
  plannedSeconds: number;
  startedAtMs: number | null;
}

const MODE_META: Record<Mode, { label: string; bg: string; darkBg: string }> = {
  focus: { label: "集中", bg: "#ba4949", darkBg: "#8f3535" },
  short: { label: "短い休憩", bg: "#38858a", darkBg: "#256468" },
  long: { label: "長い休憩", bg: "#397097", darkBg: "#2a5473" },
};

const CATEGORIES = ["文書", "スライド", "開発", "勉強", "研究", "就活", "運営", "掃除", "その他"];
const ESTIMATE_CHIPS: (number | null)[] = [null, 15, 25, 50, 75, 100, 150];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function fmtDuration(totalSeconds: number): string {
  const s = Math.round(totalSeconds);
  if (s < 60) return `${s}秒`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}時間${m}分` : `${h}時間`;
  return `${m}分`;
}

function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dateLabel(d: Date): string {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameDay(d, now)) return "今日";
  if (isSameDay(d, yesterday)) return "昨日";
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// 電子音はメインプロセスからの通知イベントで一度だけ鳴らす。
let audio: AudioContext | null = null;
async function playChime(kind: "alarm" | "start" | "preview", volume = 100): Promise<boolean> {
  if (volume <= 0) return true;
  try {
    audio ??= new AudioContext();
    await audio.resume();
    const pairs = kind === "start" ? 1 : kind === "preview" ? 1 : 3;
    const begin = audio.currentTime + 0.03;
    for (let i = 0; i < pairs * 2; i++) {
      const osc = audio.createOscillator(), gain = audio.createGain();
      const at = begin + i * (kind === "start" ? 0.2 : 0.45);
      osc.type = "triangle";
      osc.frequency.value = i % 2 === 0 ? 880 : 659.25;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.45 * volume / 100), at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      osc.connect(gain).connect(audio.destination);
      osc.start(at); osc.stop(at + 0.2);
    }
    return true;
  } catch { return false; }
}

export function App() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const data = stateQuery.data;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const [timer, setTimer] = useState<TimerLocal | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [notice, setNotice] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [miniVisible,setMiniVisible]=useState(false);
  useEffect(()=>{
    const off=window.pomo.onMiniVisibility(setMiniVisible);
    void window.pomo.isMiniVisible().then(setMiniVisible);
    return off;
  },[]);
  const toggleMini=()=>{void window.pomo.toggleMini().then(setMiniVisible).catch(()=>setNotice("ミニタイマーを開けませんでした"));};
  const [showFinish, setShowFinish] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingMode, setPendingMode] = useState<Mode | null>(null);
  // Museからのタスク更新、OSのスリープによる一時停止を反映。
  useEffect(() => window.pomo.onChanged(() => { void queryClient.invalidateQueries({queryKey:["state"]}); }), [queryClient]);
  useEffect(() => window.pomo.onAlarm((volume) => { void playChime("alarm", volume); }), []);
  useEffect(() => window.pomo.onStarted((volume) => { void playChime("start", volume); }), []);
  useEffect(() => window.pomo.onFinishRequested(()=>{
    setPendingMode(null);setConfirmReset(false);setShowFinish(true);
    document.getElementById("timer-panel")?.scrollIntoView({block:"start"});
  }),[]);

  // サーバーのタイマー状態と同期する（開始/一時停止は saveTimer で保存済みなので競合しない）
  const serverTimerJson = data ? JSON.stringify(data.timer) : "";
  useEffect(() => {
    if (!data) return;
    const t = data.timer;
    setNowMs(Date.now());
    setTimer({
      mode: t.mode,
      taskId: t.taskId,
      status: t.status,
      accumulatedSeconds: t.accumulatedSeconds,
      segmentStartedAtMs: t.segmentStartedAt ? new Date(t.segmentStartedAt).getTime() : null,
      plannedSeconds: t.plannedSeconds,
      startedAtMs: t.startedAt ? new Date(t.startedAt).getTime() : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverTimerJson]);

  const running = timer?.status === "running";
  useEffect(() => {
    if (!running) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    const onVisible = () => setNowMs(Date.now());
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [running]);

  // 表示用の経過秒数。操作ハンドラでは nowMs（描画時刻）ではなく実時刻で計算し、
  // タブが裏に回って interval が間引かれていても正確に記録する。
  const computeElapsed = (t: TimerLocal, atMs: number = Date.now()): number => {
    if (t.status === "running" && t.segmentStartedAtMs) {
      return t.accumulatedSeconds + Math.max(0, (atMs - t.segmentStartedAtMs) / 1000);
    }
    return t.accumulatedSeconds;
  };

  const elapsed = useMemo(() => {
    if (!timer) return 0;
    return computeElapsed(timer, nowMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer, nowMs]);

  const planned = timer?.plannedSeconds ?? 1500;
  const overtime = elapsed > planned;
  const remaining = planned - elapsed;
  const displayTime = overtime ? `+${fmtClock(elapsed - planned)}` : fmtClock(Math.ceil(remaining));

  const settings = data?.settings;
  const plannedFor = (mode: Mode) =>
    ((mode === "focus" ? settings?.focusMinutes : mode === "short" ? settings?.shortMinutes : settings?.longMinutes) ?? 25) * 60;

  const refetchTimer = () => queryClient.invalidateQueries({queryKey:["state"]});
  const saveTimerMutation = useMutation({
    scope: {id:"timer"},
    mutationFn: ({next,expected}:{next:TimerLocal;expected:TimerLocal}) => api.saveTimer({...next,expected}),
    onSuccess: refetchTimer,
    onError: (error) => {setNotice("タイマー状態の保存に失敗しました: "+error.message);void refetchTimer();},
  });
  const toggleTimerMutation = useMutation({
    scope: {id:"timer"},
    mutationFn: (expected:TimerLocal)=>window.pomo.toggleTimer(expected),
    onSuccess:refetchTimer,
    onError:(error)=>{setNotice(error.message);void refetchTimer();},
  });
  const applyTimer = (t: TimerLocal) => {
    if(timer&&!saveTimerMutation.isPending&&!toggleTimerMutation.isPending)saveTimerMutation.mutate({next:t,expected:timer});
  };

  const soundOn = settings?.sound ?? true;
  const volume = settings?.volume ?? 100;

  // 通知判定はメインプロセスに委任する（画面が非表示でも継続）。
  const testSound = (volumePercent: number) => playChime("preview", volumePercent);

  useEffect(() => {
    if (timer && timer.status !== "idle") {
      document.title = `${displayTime} - ${MODE_META[timer.mode].label} | ポモドーロタイマー`;
    } else {
      document.title = "ポモドーロタイマー";
    }
  }, [displayTime, timer]);

  const startPause = () => {
    if(!timer||saveTimerMutation.isPending||toggleTimerMutation.isPending||finishMutation.isPending)return;
    setNotice("");
    toggleTimerMutation.mutate(timer);
  };

  const switchMode = (mode: Mode, discard: boolean) => {
    if (!timer) return;


    setPendingMode(null);
    setShowFinish(false);
    setConfirmReset(false);
    setNotice("");
    applyTimer({
      mode,
      taskId: timer.taskId,
      status: "idle",
      accumulatedSeconds: 0,
      segmentStartedAtMs: null,
      plannedSeconds: plannedFor(mode),
      startedAtMs: null,
    });
    if (discard) setNotice("記録せずに切り替えました。");
  };

  const requestMode = (mode: Mode) => {
    if (!timer || mode === timer.mode) return;
    if (computeElapsed(timer) >= 10) {
      setPendingMode(mode);
    } else {
      switchMode(mode, false);
    }
  };

  const resetTimer = () => {
    if (!timer) return;


    setConfirmReset(false);
    setShowFinish(false);
    applyTimer({
      ...timer,
      status: "idle",
      accumulatedSeconds: 0,
      segmentStartedAtMs: null,
      plannedSeconds: plannedFor(timer.mode),
      startedAtMs: null,
    });
    setNotice("リセットしました（記録はされていません）。");
  };

  const selectTask = (taskId: number | null) => {
    if (!timer) return;
    if (timer.status !== "idle" && timer.taskId !== taskId) {
      setNotice("計測中のタスクは、記録して終了してから変更してください。");
      return;
    }
    applyTimer({ ...timer, taskId });
  };

  const finishMutation = useMutation({
    scope: {id:"timer"},
    mutationFn: (args: Parameters<typeof api.finishSession>[0]) => api.finishSession(args),
    onSuccess: (_res, args) => {
      setShowFinish(false);
      setNotice(
        args.mode === "focus"
          ? `${fmtDuration(args.actualSeconds)}を記録しました。おつかれさまでした。`
          : "休憩を記録しました。",
      );
      return invalidate();
    },
    onError: (e) => {setNotice(`記録に失敗しました: ${e instanceof Error ? e.message : "不明なエラー"}`);void invalidate();},
  });

  if (stateQuery.error) {
    return (
      <div className="min-h-screen" style={{ backgroundColor: MODE_META.focus.bg }}>

        <div className="px-4 py-16 text-center text-white">
          <p>読み込みに失敗しました。</p>
          <button
            type="button"
            onClick={() => stateQuery.refetch()}
            className="mt-4 rounded bg-white px-5 py-2 font-bold text-[#ba4949]"
          >
            再読み込み
          </button>
        </div>
      </div>
    );
  }

  if (stateQuery.isPending || !timer || !data || !settings) {
    return (
      <div className="min-h-screen" style={{ backgroundColor: MODE_META.focus.bg }}>

        <p className="px-4 py-16 text-center text-white/90">読み込み中…</p>
      </div>
    );
  }
  const busy = saveTimerMutation.isPending || toggleTimerMutation.isPending || finishMutation.isPending;
  const mode = timer.mode;
  const bg = MODE_META[mode].bg;
  const activeTask = data.tasks.find((t) => t.id === timer.taskId) ?? null;
  const todayFocus = data.sessions.filter(
    (s) => s.mode === "focus" && isSameDay(new Date(s.endedAt), new Date()),
  );
  const todaySeconds = todayFocus.reduce((sum, s) => sum + s.actualSeconds, 0);
  const todayOvertime = todayFocus.reduce(
    (sum, s) => sum + Math.max(0, s.actualSeconds - s.plannedSeconds),
    0,
  );
  const sessionNumber = todayFocus.length + 1;
  const progress = Math.min(1, elapsed / planned);

  const suggestedNext: Mode =
    mode === "focus" ? (sessionNumber % 4 === 0 ? "long" : "short") : "focus";

  return (
    <div
      className="min-h-screen text-white transition-colors duration-500"
      style={{ backgroundColor: bg }}
    >

      {/* 進捗バー */}
      <div className="fixed inset-x-0 top-0 z-20 h-1 bg-black/15" aria-hidden="true">
        <div
          className="h-full transition-[width] duration-300"
          style={{
            width: `${progress * 100}%`,
            backgroundColor: overtime ? "#ffd166" : "rgba(255,255,255,0.85)",
          }}
        />
      </div>

      <main className="mx-auto w-full max-w-xl px-4 pb-16">
        {/* ヘッダー操作 */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-b border-white/20 py-3">
          <button
            type="button"
            onClick={toggleMini}
            aria-pressed={miniVisible}
            className="min-h-9 rounded bg-white/20 px-3 text-sm font-medium hover:bg-white/30"
          >
            {miniVisible ? "ミニタイマーを隠す" : "ミニタイマー"}
          </button>
          <button
            type="button"
            onClick={() => void window.pomo.hide()}
            aria-label="タスクトレイに格納"
            className="min-h-9 rounded bg-white px-3 text-sm font-bold hover:bg-white/90"
            style={{ color: bg }}
          >
            トレイに格納
          </button>
          <a
            href="#records"
            className="flex min-h-9 items-center rounded bg-white/20 px-3 text-sm font-medium hover:bg-white/30"
          >
            記録
          </a>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            aria-expanded={showSettings}
            className="min-h-9 rounded bg-white/20 px-3 text-sm font-medium hover:bg-white/30"
          >
            設定
          </button>
        </div>

        {showSettings && (
          <SettingsPanel
            settings={settings}
            onTestSound={testSound}
            onSaved={(next) => {
              setShowSettings(false);
              if (timer.status === "idle" && elapsed < 1) {
                const mins =
                  timer.mode === "focus" ? next.focusMinutes : timer.mode === "short" ? next.shortMinutes : next.longMinutes;
                applyTimer({ ...timer, plannedSeconds: mins * 60 });
              }
              invalidate();
            }}
            onError={(msg) => setNotice(msg)}
          />
        )}

        {/* タイマーパネル */}
        <section id="timer-panel" aria-label="タイマー" className="mt-6 rounded-lg bg-white/[0.13] px-4 py-6 text-center sm:px-8">
          <div className="flex flex-wrap justify-center gap-1" role="tablist" aria-label="モード">
            {(Object.keys(MODE_META) as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => requestMode(m)}
                disabled={busy}
                className={`min-h-9 rounded px-3 text-sm sm:px-4 sm:text-base ${
                  mode === m ? "bg-black/25 font-bold" : "font-medium hover:bg-white/10"
                }`}
              >
                {MODE_META[m].label}
              </button>
            ))}
          </div>

          <div
            className="mt-2 font-bold tabular-nums leading-none tracking-tight"
            style={{
              fontSize: "clamp(72px, 22vw, 128px)",
              color: overtime ? "#ffd166" : "#ffffff",
            }}
            aria-live="off"
            aria-label={`残り時間 ${displayTime}`}
          >
            {displayTime}
          </div>

          <div className="mt-1 flex min-h-6 flex-wrap items-center justify-center gap-2 text-sm text-white/90">
            {overtime ? (
              <span className="rounded-full bg-[#ffd166] px-3 py-0.5 font-bold text-[#5b3a00]">
                {Math.round(planned / 60)}分超過 — カウントアップ中
              </span>
            ) : timer.status === "paused" ? (
              <span>一時停止中</span>
            ) : null}
            {elapsed >= 1 && <span>経過 {fmtClock(elapsed)}</span>}
            {mode === "focus" && <span>予定 {Math.round(planned / 60)}分</span>}
          </div>

          <button
            type="button"
            onClick={startPause}
            disabled={busy}
            className="mt-4 w-52 max-w-full rounded bg-white py-3 text-xl font-bold uppercase tracking-wide shadow-[0_5px_0_rgba(0,0,0,0.2)] transition active:translate-y-1 active:shadow-none"
            style={{ color: bg }}
          >
            {timer.status === "running" ? "一時停止" : timer.status === "paused" ? "再開" : "スタート"}
          </button>

          {timer.status === "running" && (
            <p className="mx-auto mt-3 max-w-md text-xs text-white/70">
              {miniVisible && !settings.windowsNotificationWhileMiniVisible
                ? (soundOn ? "予定時間に音で知らせます（Windows通知はオフ）。" : "ミニタイマー表示中はWindows通知・通知音ともにオフです。")
                : (soundOn ? "予定時間に音とWindows通知で知らせます。" : "予定時間にWindows通知で知らせます。")}
              ウィンドウを閉じても計測は続きます。
            </p>
          )}

          {elapsed >= 1 && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowFinish((v) => !v)}
                aria-expanded={showFinish}
                className="min-h-10 rounded bg-black/25 px-4 font-bold hover:bg-black/35"
              >
                終了して記録
              </button>
              {confirmReset ? (
                <>
                  <span className="text-sm">記録せずにリセットしますか？</span>
                  <button type="button" onClick={resetTimer} className="min-h-10 rounded bg-white px-3 font-bold text-[#ba4949]">
                    リセットする
                  </button>
                  <button type="button" onClick={() => setConfirmReset(false)} className="min-h-10 rounded bg-white/20 px-3">
                    やめる
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="min-h-10 rounded px-3 text-sm text-white/85 underline-offset-2 hover:underline"
                >
                  記録せずリセット
                </button>
              )}
            </div>
          )}

          {pendingMode && (
            <div className="mx-auto mt-4 max-w-md rounded bg-black/25 px-4 py-3 text-left text-sm">
              <p>
                {fmtDuration(elapsed)}経過しています。{MODE_META[pendingMode].label}に切り替える前に記録しますか？
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPendingMode(null);
                    setShowFinish(true);
                  }}
                  className="min-h-9 rounded bg-white px-3 font-bold"
                  style={{ color: bg }}
                >
                  先に記録する
                </button>
                <button
                  type="button"
                  onClick={() => switchMode(pendingMode, true)}
                  className="min-h-9 rounded bg-white/20 px-3"
                >
                  記録せず切り替え
                </button>
                <button type="button" onClick={() => setPendingMode(null)} className="min-h-9 rounded px-3 underline">
                  キャンセル
                </button>
              </div>
            </div>
          )}

          {showFinish && elapsed >= 1 && (
            <FinishPanel
              mode={mode}
              elapsedSeconds={Math.round(elapsed)}
              plannedSeconds={planned}
              task={activeTask}
              suggestedNext={suggestedNext}
              pending={finishMutation.isPending}
              onCancel={() => setShowFinish(false)}
              onFinish={(nextMode, note, markDone) => {


                const actual = computeElapsed(timer);
                finishMutation.mutate({
                  taskId: timer.taskId,
                  mode,
                  plannedSeconds: planned,
                  actualSeconds: Math.max(1, Math.round(actual)),
                  expected: timer,
                  startedAtMs: timer.startedAtMs ?? Date.now() - Math.round(actual) * 1000,
                  note,
                  markTaskDone: markDone,
                  nextNote: note,
                  nextMode,
                  nextPlannedSeconds: plannedFor(nextMode),
                });
              }}
            />
          )}
        </section>

        {/* 現在のタスク表示 */}
        <div className="mt-5 text-center">
          <p className="text-sm text-white/75">
            {mode === "focus" ? `#${sessionNumber} 今日${sessionNumber}回目の集中` : "休憩中"}
          </p>
          <p className="mt-0.5 text-lg font-medium">
            {mode !== "focus"
              ? "ゆっくり休んでください"
              : activeTask
                ? activeTask.title
                : "下のタスクを選ぶか、追加してください"}
          </p>
          {mode === "focus" && activeTask?.nextNote && (
            <p className="mx-auto mt-1 max-w-md text-sm text-white/85">
              次の一手メモ: {activeTask.nextNote}
            </p>
          )}
        </div>

        {notice && (
          <p role="status" className="mx-auto mt-4 max-w-md rounded bg-black/25 px-4 py-2.5 text-center text-sm">
            {notice}
          </p>
        )}

        <TaskSection
          tasks={data.tasks}
          activeTaskId={timer.taskId}
          onSelect={selectTask}
          onChanged={invalidate}
          onError={setNotice}
        />

        <div id="records" className="scroll-mt-4">
          <StatsSection
            todaySeconds={todaySeconds}
            todayCount={todayFocus.length}
            todayOvertime={todayOvertime}
            tasks={data.tasks}
            sessions={data.sessions}
          />
          <HistorySection
            sessions={data.sessions}
            tasks={data.tasks}
            onChanged={invalidate}
            onError={setNotice}
          />
        </div>

        <p className="mt-10 text-center text-xs text-white/60">
          予定時間を過ぎても止まりません。超過分も含めて記録されるので、次回の見積もりに使えます。
        </p>
      </main>
    </div>
  );
}

function SettingsPanel({
  settings,
  onSaved,
  onError,
  onTestSound,
}: {
  settings: State["settings"];
  onSaved: (next: State["settings"]) => void;
  onError: (msg: string) => void;
  onTestSound: (volumePercent: number) => Promise<boolean>;
}) {
  const [focus, setFocus] = useState(String(settings.focusMinutes));
  const [short, setShort] = useState(String(settings.shortMinutes));
  const [long, setLong] = useState(String(settings.longMinutes));
  const [sound, setSound] = useState(settings.sound);
  const [volume, setVolume] = useState(settings.volume);
  const [windowsNotificationWhileMiniVisible,setWindowsNotificationWhileMiniVisible]=useState(settings.windowsNotificationWhileMiniVisible);
  const [testMessage, setTestMessage] = useState("");

  const save = useMutation({
    mutationFn: () =>
      api.saveSettings({
        focusMinutes: Number(focus),
        shortMinutes: Number(short),
        longMinutes: Number(long),
        sound,
        volume,
        windowsNotificationWhileMiniVisible,
      }),
    onSuccess: () =>
      onSaved({
        focusMinutes: Number(focus),
        shortMinutes: Number(short),
        longMinutes: Number(long),
        sound,
        volume,
        windowsNotificationWhileMiniVisible,
      }),
    onError: (e) => onError(`設定の保存に失敗しました: ${e instanceof Error ? e.message : ""}`),
  });

  const previewVolume = (value: number) => {
    if (value === 0) {
      setTestMessage("音量が0%なので音は鳴りません。スライダーを上げて試してください。");
      void onTestSound(0);
      return;
    }
    void onTestSound(value).then((ok) =>
      setTestMessage(
        ok
          ? sound
            ? `${value}%で再生しました。予定時間にもこの音量で鳴ります。`
            : `${value}%で再生しました。ただし通知音がオフなので、予定時間には鳴りません。`
          : "再生できませんでした。Windowsの音量を確認してください。",
      ),
    );
  };

  const fields: { label: string; value: string; set: (v: string) => void; field: object }[] = [
    { label: "集中（分）", value: focus, set: setFocus, field: {type:"number",min:1,max:240,required:true} },
    { label: "短い休憩（分）", value: short, set: setShort, field: {type:"number",min:1,max:120,required:true} },
    { label: "長い休憩（分）", value: long, set: setLong, field: {type:"number",min:1,max:240,required:true} },
  ];

  return (
    <form
      className="mt-4 rounded-lg bg-white p-4 text-left text-[#1c1c1e]"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 className="font-bold">設定</h2>
      <div className="mt-3 grid grid-cols-3 gap-3">
        {fields.map((f) => (
          <label key={f.label} className="text-sm">
            <span className="mb-1 block text-[#6b7280]">{f.label}</span>
            <input
              {...f.field}
              aria-label={f.label}
              value={f.value}
              onChange={(e) => f.set(e.target.value)}
              className="w-full rounded border border-[#e5e7eb] px-2 py-1.5 tabular-nums"
            />
          </label>
        ))}
      </div>
      <label className="mt-3 flex min-h-9 cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} className="h-5 w-5" />
        予定時間に達したら音で知らせる（タイマーは止まりません）
      </label>
      <p className="mt-1 text-xs text-[#6b7280]">
        ウィンドウを閉じてもタスクトレイで動作します。PCのスリープ時、アプリ終了時は一時停止します。
      </p>
      <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#e5e7eb] px-3 py-2.5">
        <div className="min-w-0">
          <p id="mini-windows-notification-label" className="text-sm font-medium">ミニタイマー表示中のWindows通知</p>
          <p id="mini-windows-notification-help" className="mt-0.5 text-xs text-[#6b7280]">オフにすると、ミニタイマー表示中のみWindows通知を出しません。通知音は上の音の設定に従います。</p>
        </div>
        <button type="button" role="switch" aria-checked={windowsNotificationWhileMiniVisible}
          aria-labelledby="mini-windows-notification-label" aria-describedby="mini-windows-notification-help"
          onClick={()=>setWindowsNotificationWhileMiniVisible(value=>!value)}
          className={`relative h-6 min-h-0 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ba4949] ${windowsNotificationWhileMiniVisible?"bg-[#ba4949]":"bg-[#9ca3af]"}`}>
          <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${windowsNotificationWhileMiniVisible?"translate-x-5":"translate-x-0"}`}/>
        </button>
      </div>
      <div className="mt-2">
        <div className="flex items-baseline justify-between text-sm">
          <label htmlFor="volume-slider" className="text-[#6b7280]">
            通知音の音量
          </label>
          <span className="font-bold tabular-nums">{volume}%</span>
        </div>
        <input
          min={0} max={100} step={1}
          type="range"
          id="volume-slider"
          aria-label="通知音の音量"
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          onPointerUp={(e) => previewVolume(Number(e.currentTarget.value))}
          onKeyUp={(e) => {
            if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
              previewVolume(Number(e.currentTarget.value));
            }
          }}
          className="min-h-11 w-full accent-[#ba4949]"
        />
        <p className="text-xs text-[#6b7280]">
          {testMessage || "スライダーを離すと、その音量で通知音が鳴ります。聞こえない場合はWindowsの音量も確認してください。"}
        </p>
      </div>
      <button
        type="submit"
        disabled={save.isPending}
        className="mt-2 min-h-10 rounded bg-[#ba4949] px-5 font-bold text-white disabled:opacity-50"
      >
        保存
      </button>
    </form>
  );
}

function FinishPanel({
  mode,
  elapsedSeconds,
  plannedSeconds,
  task,
  suggestedNext,
  pending,
  onCancel,
  onFinish,
}: {
  mode: Mode;
  elapsedSeconds: number;
  plannedSeconds: number;
  task: Task | null;
  suggestedNext: Mode;
  pending: boolean;
  onCancel: () => void;
  onFinish: (nextMode: Mode, note: string, markDone: boolean) => void;
}) {
  const [note, setNote] = useState(task?.nextNote ?? "");
  const [markDone, setMarkDone] = useState(false);
  const over = elapsedSeconds - plannedSeconds;

  return (
    <div className="mx-auto mt-4 max-w-md rounded-lg bg-white p-4 text-left text-[#1c1c1e]">
      <p className="font-bold">
        {mode === "focus" ? "集中" : "休憩"} {fmtDuration(elapsedSeconds)}
        {over > 0 && <span className="ml-2 rounded-full bg-[#fff3d6] px-2 py-0.5 text-sm text-[#8a5a00]">超過 +{fmtDuration(over)}</span>}
      </p>
      {mode === "focus" && task && (
        <p className="mt-1 text-sm text-[#6b7280]">
          {task.title}
          {task.estimateMinutes != null &&
            `（見積もり ${task.estimateMinutes}分 / これまでの実績 ${fmtDuration(task.actualSeconds)}）`}
        </p>
      )}
      {mode === "focus" && !task && (
        <p className="mt-1 text-sm text-[#6b7280]">タスク未選択のまま記録されます。</p>
      )}
      <label className="mt-3 block text-sm">
        <span className="mb-1 block text-[#6b7280]">次の一手メモ（再開するときの手がかり・任意）</span>
        <input
          maxLength={200}
          aria-label="次の一手メモ"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例: 小6のエピソードを3行書く"
          className="w-full rounded border border-[#e5e7eb] px-2 py-1.5"
        />
      </label>
      {mode === "focus" && task && !task.done && (
        <label className="mt-2 flex min-h-9 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={markDone} onChange={(e) => setMarkDone(e.target.checked)} className="h-5 w-5" />
          このタスクを完了にする
        </label>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => onFinish(suggestedNext, note.trim(), markDone)}
          className="min-h-11 flex-1 rounded bg-[#ba4949] px-4 font-bold text-white disabled:opacity-50"
        >
          記録して{MODE_META[suggestedNext].label}へ
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => onFinish(mode, note.trim(), markDone)}
          className="min-h-11 rounded border border-[#e5e7eb] px-4 font-medium disabled:opacity-50"
        >
          記録のみ
        </button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 text-[#6b7280] underline">
          キャンセル
        </button>
      </div>
    </div>
  );
}

function TaskSection({
  tasks,
  activeTaskId,
  onSelect,
  onChanged,
  onError,
}: {
  tasks: Task[];
  activeTaskId: number | null;
  onSelect: (id: number | null) => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);
  const estimateTotal = open.reduce((sum, t) => sum + (t.estimateMinutes ?? 0), 0);
  const actualTotal = open.reduce((sum, t) => sum + t.actualSeconds, 0);

  return (
    <section aria-label="タスク" className="mt-8">
      <div className="flex items-baseline justify-between border-b-2 border-white/70 pb-2">
        <h2 className="text-lg font-bold">タスク</h2>
        {open.length > 0 && (
          <p className="text-sm text-white/85">
            見積もり合計 {estimateTotal}分 / 実績 {fmtDuration(actualTotal)}
          </p>
        )}
      </div>

      <ul className="mt-3 space-y-2">
        {[...open, ...done].map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            active={task.id === activeTaskId}
            onSelect={() => onSelect(task.id === activeTaskId ? null : task.id)}
            onChanged={onChanged}
            onError={onError}
          />
        ))}
      </ul>

      {tasks.length === 0 && !adding && (
        <p className="mt-3 text-center text-sm text-white/85">
          まずタスクを追加して、見積もりを入れてみてください。終わったときに実績と比べられます。
        </p>
      )}

      {adding ? (
        <TaskForm
          onCancel={() => setAdding(false)}
          onSubmit={async (values) => {
            const res = await api.addTask(values);
            onSelect(res.id);
            setAdding(false);
            onChanged();
          }}
          onError={onError}
          submitLabel="追加して選択"
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-white/50 bg-black/10 font-bold hover:bg-black/20"
        >
          <span aria-hidden="true" className="text-xl leading-none">+</span> タスクを追加
        </button>
      )}
    </section>
  );
}

function TaskForm({
  initial,
  onCancel,
  onSubmit,
  onError,
  submitLabel,
}: {
  initial?: Task;
  onCancel: () => void;
  onSubmit: (values: { title: string; category: string; estimateMinutes: number | null }) => Promise<void>;
  onError: (msg: string) => void;
  submitLabel: string;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [category, setCategory] = useState(initial?.category ?? "文書");
  const [estimate, setEstimate] = useState<number | null>(initial?.estimateMinutes ?? 50);
  const [customEstimate, setCustomEstimate] = useState("");
  const [titleError, setTitleError] = useState("");
  const [pending, setPending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setTitleError("タスク名を入力してください");
      return;
    }
    const est = customEstimate.trim() ? Number(customEstimate) : estimate;
    if (est != null && (!Number.isFinite(est) || est < 1)) {
      setTitleError("見積もりは1分以上の数字で入力してください");
      return;
    }
    setPending(true);
    try {
      await onSubmit({ title: title.trim(), category: category.trim() || "その他", estimateMinutes: est });
    } catch (err) {
      onError(`保存に失敗しました: ${err instanceof Error ? err.message : ""}`);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-3 rounded-lg bg-white p-4 text-left text-[#1c1c1e]">
      <label className="block text-sm">
        <span className="mb-1 block text-[#6b7280]">タスク名</span>
        <input
          maxLength={120} required
          aria-label="タスク名"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleError("");
          }}
          placeholder="例: ES自分史の下書き"
          className="w-full rounded border border-[#e5e7eb] px-2 py-2"
          autoFocus={!initial}
        />
      </label>
      {titleError && (
        <p role="alert" className="mt-1 text-sm text-[#ba4949]">
          {titleError}
        </p>
      )}
      <div className="mt-3">
        <span className="mb-1 block text-sm text-[#6b7280]">カテゴリ</span>
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={`min-h-9 rounded-full px-3 text-sm ${
                category === c ? "bg-[#ba4949] font-bold text-white" : "bg-[#f2f2f7] hover:bg-[#e5e7eb]"
              }`}
            >
              {c}
            </button>
          ))}
          <input
            maxLength={30}
            aria-label="カテゴリ自由入力"
            value={CATEGORIES.includes(category) ? "" : category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="自由入力"
            className="min-h-9 w-24 rounded-full border border-[#e5e7eb] px-3 text-sm"
          />
        </div>
      </div>
      <div className="mt-3">
        <span className="mb-1 block text-sm text-[#6b7280]">見積もり（何分かかると思うか）</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {ESTIMATE_CHIPS.map((mins) => (
            <button
              key={String(mins)}
              type="button"
              aria-pressed={estimate === mins && !customEstimate}
              onClick={() => {
                setEstimate(mins);
                setCustomEstimate("");
              }}
              className={`min-h-9 rounded-full px-3 text-sm tabular-nums ${
                estimate === mins && !customEstimate
                  ? "bg-[#ba4949] font-bold text-white"
                  : "bg-[#f2f2f7] hover:bg-[#e5e7eb]"
              }`}
            >
              {mins == null ? "なし" : `${mins}分`}
            </button>
          ))}
          <input
            type="number" min={1} max={10000}
            aria-label="見積もり分数（自由入力）"
            value={customEstimate}
            onChange={(e) => setCustomEstimate(e.target.value)}
            placeholder="分数"
            className="min-h-9 w-20 rounded-full border border-[#e5e7eb] px-3 text-sm tabular-nums"
          />
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 flex-1 rounded bg-[#ba4949] font-bold text-white disabled:opacity-50"
        >
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="min-h-11 rounded px-4 text-[#6b7280] underline">
          キャンセル
        </button>
      </div>
    </form>
  );
}

function TaskRow({
  task,
  active,
  onSelect,
  onChanged,
  onError,
}: {
  task: Task;
  active: boolean;
  onSelect: () => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleDone = useMutation({
    mutationFn: () =>
      api.updateTask({
        id: task.id,
        title: task.title,
        category: task.category,
        estimateMinutes: task.estimateMinutes,
        done: !task.done,
        nextNote: task.nextNote,
      }),
    onSuccess: onChanged,
    onError: (e) => onError(`更新に失敗しました: ${e instanceof Error ? e.message : ""}`),
  });

  const remove = useMutation({
    mutationFn: () => api.deleteTask({ id: task.id }),
    onSuccess: onChanged,
    onError: (e) => onError(`削除に失敗しました: ${e instanceof Error ? e.message : ""}`),
  });

  const ratio =
    task.estimateMinutes != null && task.actualSeconds > 0
      ? task.actualSeconds / (task.estimateMinutes * 60)
      : null;

  if (editing) {
    return (
      <li>
        <TaskForm
          initial={task}
          onCancel={() => setEditing(false)}
          onSubmit={async (values) => {
            await api.updateTask({
              id: task.id,
              ...values,
              done: task.done,
              nextNote: task.nextNote,
            });
            setEditing(false);
            onChanged();
          }}
          onError={onError}
          submitLabel="保存"
        />
      </li>
    );
  }

  return (
    <li
      className={`rounded-lg bg-white text-[#1c1c1e] ${active ? "outline-4 outline-black/30" : ""} ${
        task.done ? "opacity-70" : ""
      }`}
    >
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={() => toggleDone.mutate()}
          aria-label={task.done ? `${task.title}を未完了に戻す` : `${task.title}を完了にする`}
          aria-pressed={task.done}
          className="flex w-12 shrink-0 items-center justify-center"
        >
          <span
            className={`flex h-6 w-6 items-center justify-center rounded-full border-2 text-sm font-bold ${
              task.done ? "border-[#ba4949] bg-[#ba4949] text-white" : "border-[#d1d5db] text-transparent"
            }`}
            aria-hidden="true"
          >
            ✓
          </span>
        </button>
        <button type="button" onClick={onSelect} aria-pressed={active} className="min-w-0 flex-1 py-3 text-left">
          <span className={`block truncate font-medium ${task.done ? "line-through" : ""}`}>{task.title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6b7280]">
            <span className="rounded-full bg-[#f2f2f7] px-2 py-0.5">{task.category}</span>
            {task.estimateMinutes != null && <span>見積もり {task.estimateMinutes}分</span>}
            {task.actualSeconds > 0 && (
              <span>
                実績 {fmtDuration(task.actualSeconds)}
                {ratio != null && (
                  <span className={ratio > 1.15 ? "font-bold text-[#b45309]" : ratio < 0.85 ? "font-bold text-[#38858a]" : ""}>
                    {" "}
                    （見積もりの{ratio.toFixed(1)}倍）
                  </span>
                )}
              </span>
            )}
            {task.sessionCount > 0 && (
              <span aria-label={`集中${task.sessionCount}回`}>
                {"●".repeat(Math.min(task.pomodoroCount, 8))}
                {task.pomodoroCount > 8 ? ` ×${task.pomodoroCount}` : ""} {task.sessionCount}回
              </span>
            )}
            {active && <span className="font-bold text-[#ba4949]">選択中</span>}
          </span>
          {task.nextNote && !task.done && (
            <span className="mt-0.5 block truncate text-xs text-[#6b7280]">次: {task.nextNote}</span>
          )}
        </button>
        <div className="flex shrink-0 flex-col justify-center pr-1">
          <button
            type="button"
            onClick={() => setEditing(true)}
            aria-label={`${task.title}を編集`}
            className="min-h-9 rounded px-2 text-sm text-[#6b7280] hover:bg-[#f2f2f7]"
          >
            編集
          </button>
          {confirmDelete ? (
            <button
              type="button"
              onClick={() => remove.mutate()}
              aria-label={`${task.title}を本当に削除`}
              className="min-h-9 rounded px-2 text-sm font-bold text-[#ba4949] hover:bg-[#f2f2f7]"
            >
              削除?
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`${task.title}を削除`}
              className="min-h-9 rounded px-2 text-sm text-[#6b7280] hover:bg-[#f2f2f7]"
            >
              削除
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function StatsSection({
  todaySeconds,
  todayCount,
  todayOvertime,
  tasks,
  sessions,
}: {
  todaySeconds: number;
  todayCount: number;
  todayOvertime: number;
  tasks: Task[];
  sessions: Session[];
}) {
  const focusSessions = sessions.filter((s) => s.mode === "focus");
  const categories = useMemo(() => {
    const map = new Map<string, { count: number; total: number; ratios: number[] }>();
    for (const s of focusSessions) {
      const cur = map.get(s.category) ?? { count: 0, total: 0, ratios: [] };
      cur.count += 1;
      cur.total += s.actualSeconds;
      map.set(s.category, cur);
    }
    for (const t of tasks) {
      if (t.estimateMinutes != null && t.actualSeconds > 0) {
        const cur = map.get(t.category) ?? { count: 0, total: 0, ratios: [] };
        cur.ratios.push(t.actualSeconds / (t.estimateMinutes * 60));
        map.set(t.category, cur);
      }
    }
    return [...map.entries()]
      .map(([category, v]) => ({
        category,
        count: v.count,
        avgSeconds: v.count ? v.total / v.count : 0,
        avgRatio: v.ratios.length ? v.ratios.reduce((a, b) => a + b, 0) / v.ratios.length : null,
        ratioSamples: v.ratios.length,
      }))
      .sort((a, b) => b.count - a.count);
  }, [focusSessions, tasks]);

  const insight = categories.find(
    (c) => c.avgRatio != null && c.ratioSamples >= 2 && (c.avgRatio >= 1.2 || c.avgRatio <= 0.8),
  );

  return (
    <section aria-label="見積もりの練習" className="mt-10">
      <h2 className="border-b-2 border-white/70 pb-2 text-lg font-bold">見積もりの練習</h2>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-black/15 px-2 py-3">
          <p className="text-xl font-bold tabular-nums">{fmtDuration(todaySeconds)}</p>
          <p className="mt-0.5 text-xs text-white/80">今日の集中</p>
        </div>
        <div className="rounded-lg bg-black/15 px-2 py-3">
          <p className="text-xl font-bold tabular-nums">{todayCount}回</p>
          <p className="mt-0.5 text-xs text-white/80">今日のセッション</p>
        </div>
        <div className="rounded-lg bg-black/15 px-2 py-3">
          <p className="text-xl font-bold tabular-nums">{fmtDuration(todayOvertime)}</p>
          <p className="mt-0.5 text-xs text-white/80">今日の超過分</p>
        </div>
      </div>

      {categories.length === 0 ? (
        <p className="mt-3 text-sm text-white/85">
          記録がたまると、カテゴリごとの平均実績と「見積もりの何倍かかったか」がここに出ます。
        </p>
      ) : (
        <div className="mt-3 overflow-hidden rounded-lg bg-white text-[#1c1c1e]">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#e5e7eb] text-left text-xs text-[#6b7280]">
                <th className="px-3 py-2 font-medium">カテゴリ</th>
                <th className="px-3 py-2 text-right font-medium">回数</th>
                <th className="px-3 py-2 text-right font-medium">1回平均</th>
                <th className="px-3 py-2 text-right font-medium">見積もり比</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.category} className="border-b border-[#f2f2f7] last:border-0">
                  <td className="px-3 py-2 font-medium">{c.category}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.count}回</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtDuration(c.avgSeconds)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {c.avgRatio != null ? (
                      <span className={c.avgRatio > 1.15 ? "font-bold text-[#b45309]" : c.avgRatio < 0.85 ? "font-bold text-[#38858a]" : ""}>
                        {c.avgRatio.toFixed(1)}倍
                      </span>
                    ) : (
                      <span className="text-[#9ca3af]">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {insight && insight.avgRatio != null && (
        <p className="mt-2 text-sm text-white/90">
          {insight.category}は見積もりの約{insight.avgRatio.toFixed(1)}倍かかっています。次は見積もりを
          {insight.avgRatio >= 1.2 ? "多めに" : "少なめに"}置くと計画が当たりやすくなります。
        </p>
      )}
    </section>
  );
}

function HistorySection({
  sessions,
  tasks,
  onChanged,
  onError,
}: {
  sessions: Session[];
  tasks: Task[];
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const [addingManual, setAddingManual] = useState(false);
  const groups = useMemo(() => {
    const map = new Map<string, Session[]>();
    for (const s of sessions) {
      const label = dateLabel(new Date(s.endedAt));
      const list = map.get(label) ?? [];
      list.push(s);
      map.set(label, list);
    }
    return [...map.entries()];
  }, [sessions]);

  const remove = useMutation({
    mutationFn: (id: number) => api.deleteSession({ id }),
    onSuccess: onChanged,
    onError: (e) => onError(`削除に失敗しました: ${e instanceof Error ? e.message : ""}`),
  });

  return (
    <section aria-label="記録" className="mt-10">
      <div className="flex items-baseline justify-between border-b-2 border-white/70 pb-2">
        <h2 className="text-lg font-bold">記録</h2>
        <button
          type="button"
          onClick={() => setAddingManual((v) => !v)}
          aria-expanded={addingManual}
          className="min-h-9 rounded bg-white/20 px-3 text-sm font-medium hover:bg-white/30"
        >
          手動で記録
        </button>
      </div>

      {addingManual && (
        <ManualForm
          tasks={tasks.filter((t) => !t.done)}
          onCancel={() => setAddingManual(false)}
          onDone={() => {
            setAddingManual(false);
            onChanged();
          }}
          onError={onError}
        />
      )}

      {sessions.length === 0 && !addingManual && (
        <p className="mt-3 text-sm text-white/85">まだ記録がありません。集中して「終了して記録」を押すとここに残ります。</p>
      )}

      {groups.map(([label, list]) => (
        <div key={label} className="mt-4">
          <h3 className="text-sm font-bold text-white/85">
            {label}
            <span className="ml-2 font-normal">
              集中 {fmtDuration(list.filter((s) => s.mode === "focus").reduce((sum, s) => sum + s.actualSeconds, 0))}
            </span>
          </h3>
          <ul className="mt-2 space-y-1.5">
            {list.map((s) => {
              const over = s.actualSeconds - s.plannedSeconds;
              const time = new Date(s.endedAt);
              return (
                <li key={s.id} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm text-[#1c1c1e]">
                  <span className="shrink-0 tabular-nums text-[#6b7280]">
                    {pad(time.getHours())}:{pad(time.getMinutes())}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {s.mode === "focus" ? s.taskTitle || "（タスクなし）" : MODE_META[s.mode].label}
                    </span>
                    {s.note && <span className="block truncate text-xs text-[#6b7280]">{s.note}</span>}
                  </span>
                  {s.mode === "focus" && (
                    <span className="hidden shrink-0 rounded-full bg-[#f2f2f7] px-2 py-0.5 text-xs text-[#6b7280] sm:inline">
                      {s.category}
                    </span>
                  )}
                  <span className="shrink-0 text-right tabular-nums">
                    <span className="font-bold">{fmtDuration(s.actualSeconds)}</span>
                    {over > 30 && (
                      <span className="block text-xs font-bold text-[#b45309]">超過 +{fmtDuration(over)}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => remove.mutate(s.id)}
                    aria-label={`${s.taskTitle || MODE_META[s.mode].label}の記録を削除`}
                    className="min-h-9 shrink-0 rounded px-2 text-[#9ca3af] hover:bg-[#f2f2f7] hover:text-[#ba4949]"
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

function ManualForm({
  tasks,
  onCancel,
  onDone,
  onError,
}: {
  tasks: Task[];
  onCancel: () => void;
  onDone: () => void;
  onError: (msg: string) => void;
}) {
  const [taskId, setTaskId] = useState<string>("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("文書");
  const [minutes, setMinutes] = useState("30");
  const [error, setError] = useState("");

  const save = useMutation({
    mutationFn: () =>
      api.addManualSession({
        taskId: taskId ? Number(taskId) : null,
        title: title.trim(),
        category,
        minutes: Number(minutes),
        note: "",
      }),
    onSuccess: onDone,
    onError: (e) => onError(`記録に失敗しました: ${e instanceof Error ? e.message : ""}`),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!taskId && !title.trim()) {
      setError("タスクを選ぶか、名前を入力してください");
      return;
    }
    if (!Number.isFinite(Number(minutes)) || Number(minutes) < 1) {
      setError("かかった分数を入力してください");
      return;
    }
    setError("");
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="mt-3 rounded-lg bg-white p-4 text-left text-[#1c1c1e]">
      <p className="text-sm text-[#6b7280]">タイマーを使わずに済んだ作業を、あとから記録できます。</p>
      <label className="mt-3 block text-sm">
        <span className="mb-1 block text-[#6b7280]">タスク</span>
        <select
          aria-label="タスク"
          value={taskId}
          onChange={(e) => setTaskId(e.target.value)}
          className="w-full rounded border border-[#e5e7eb] px-2 py-2"
        >
          <option value="">（タスクなし・名前を入力）</option>
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      {!taskId && (
        <>
          <label className="mt-3 block text-sm">
            <span className="mb-1 block text-[#6b7280]">名前</span>
            <input
              maxLength={120}
              aria-label="名前"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例: スライドの図を作り直した"
              className="w-full rounded border border-[#e5e7eb] px-2 py-2"
            />
          </label>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
                className={`min-h-9 rounded-full px-3 text-sm ${
                  category === c ? "bg-[#ba4949] font-bold text-white" : "bg-[#f2f2f7] hover:bg-[#e5e7eb]"
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </>
      )}
      <label className="mt-3 block text-sm">
        <span className="mb-1 block text-[#6b7280]">かかった時間（分）</span>
        <input
          type="number" min={1} max={1440} required
          aria-label="かかった時間（分）"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          className="w-28 rounded border border-[#e5e7eb] px-2 py-2 tabular-nums"
        />
      </label>
      {error && (
        <p role="alert" className="mt-2 text-sm text-[#ba4949]">
          {error}
        </p>
      )}
      <div className="mt-4 flex gap-2">
        <button
          type="submit"
          disabled={save.isPending}
          className="min-h-11 flex-1 rounded bg-[#ba4949] font-bold text-white disabled:opacity-50"
        >
          記録する
        </button>
        <button type="button" onClick={onCancel} className="min-h-11 rounded px-4 text-[#6b7280] underline">
          キャンセル
        </button>
      </div>
    </form>
  );
}
