import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../desktop/store";
import { shouldShowWindowsNotification } from "../desktop/notifications";

test("ミニタイマーを表示中の場合に限りWindows通知を抑制する",()=>{
  for (const miniVisible of [false,true]) {
    assert.equal(shouldShowWindowsNotification({windowsNotificationWhileMiniVisible:true},miniVisible),true);
    assert.equal(shouldShowWindowsNotification({windowsNotificationWhileMiniVisible:false},miniVisible),!miniVisible);
  }
});

test("旧バージョンのデータを引き継ぎ、切り替えを永続保存する",()=>{
  const dir=mkdtempSync(join(tmpdir(),"pomo-notifications-"));
  try {
    const file=join(dir,"state.json");
    const original=new Store(file);
    original.invoke("addTask",{title:"既存タスク",category:"研究"});
    const oldData=JSON.parse(readFileSync(file,"utf8"));
    delete oldData.settings.windowsNotificationWhileMiniVisible;
    writeFileSync(file,JSON.stringify(oldData));
    const migrated=new Store(file);
    assert.equal(migrated.settings.windowsNotificationWhileMiniVisible,true);
    migrated.invoke("saveSettings",{...migrated.settings,windowsNotificationWhileMiniVisible:false});
    const reopened=new Store(file);
    assert.equal(reopened.settings.windowsNotificationWhileMiniVisible,false);
    assert.equal(reopened.settings.sound,true); // 音量と通知音は変更しない
    assert.equal(reopened.settings.volume,100);
    assert.equal(reopened.state().tasks[0].title,"既存タスク");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
