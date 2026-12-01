// 新访客复位（第十二轮，现场反馈 #2：网页不复位，下一位来宾接着上一位的状态）。
// 一段时间（默认 45 秒，site.json 的 resetAfterSeconds）没有真正的来宾活动就整场清零，回到开场待机：
//   对话与模型会话、讲解、展示屏、提示卡、路线全部回到初始。
// 来宾活动 = 识别出的话、打字提问、点按屏幕或按键；噪声误触发的收音不算。小D 正在讲、正在播视频、暂停中都不算空闲。
// 右上角常驻“重新开始”，讲解员或来宾随时可以一键清零。
const CSS = `.gd-restart{position:fixed;top:12px;right:12px;z-index:55;font:inherit;font-size:14px;padding:6px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.35);background:rgba(16,18,30,.45);color:#fff;cursor:pointer;backdrop-filter:blur(6px)}
.gd-restart:hover{background:rgba(16,18,30,.7)}`;

export class Visitor {
  constructor(tour) {
    this.tour = tour; this.v = tour.voice;
    this.last = Date.now(); this.lastBusy = 0; this.active = false;
    const mark = () => this.activity();
    addEventListener('pointerdown', mark, true);
    addEventListener('keydown', mark, true);
    this.mountButton();
    this.timer = setInterval(() => this.check(), 1000);
  }

  get limit() { return Math.max(15, +(this.tour.site?.resetAfterSeconds ?? 45)) * 1000; }

  activity() { this.last = Date.now(); this.active = true; }

  // 有没有一场正在进行的参观（还在待机就不用清）
  inSession() {
    const v = this.v, t = this.tour;
    return this.active || !!v.awakened || !!v.tour?.started || t.running || !!(t.deck.deck && t.deck.active) || !!v.selectedScene || (!!v.gd?.screen?.isOpen && !t.attracting);
  }

  busy() {
    const v = this.v, t = this.tour;
    return !!(v.paused || t.isTalking() || v.ptt || v.pendingTurn || v.awaitingTools || v.tour?.state === 'video' || t.resuming || t.resumeWaiting || this.resetting);
  }

  check() {
    if (this.busy()) { this.lastBusy = Date.now(); return; }
    if (!this.inSession()) { this.active = false; return; }
    if (Date.now() - Math.max(this.last, this.lastBusy) >= this.limit) this.reset('idle');
  }

  mountButton() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
    const b = this.button = document.createElement('button');
    b.type = 'button'; b.className = 'gd-restart'; b.textContent = '重新开始'; b.title = '清掉上一位来宾的状态，回到开场';
    b.onclick = e => { e.stopPropagation(); this.reset('button'); };
    document.body.append(b);
  }

  async reset(reason = 'idle') {
    const t = this.tour, v = this.v;
    if (this.resetting) return;
    this.resetting = true;
    try {
      t.pauser?.resume();
      clearTimeout(t.afterAppTimer); clearInterval(t.afterDeckTimer); clearInterval(t.afterSceneTimer); clearInterval(t.navTimer);
      t.afterDeck = null; t.afterScene = null; t.current = null; t.offered = false;
      t.cancel(); t.deck.stop(); t.guide.visible = false;
      try { v.gd?.screen?.close(); } catch {}
      const h = t.host;
      if (h) { h.waiting?.resolve(false); h.asked?.clear(); h.facts = null; h.closingUntil = 0; h.manualCue = null; h.hideCue?.(); }
      if (v.gd) { v.gd.focus = {current: null, previous: null}; v.gd.list = []; v.gd.pendingFacts = null; v.gd.tourDone = false; }
      try { sessionStorage.removeItem('littled.resume'); } catch {}
      t.applySite?.();
      t.hall?.walkHome();
      v.stopVision?.();
      const wasReady = v.ready;
      v.returnToWelcome?.();            // 清对话上下文、实验室导览、消息列表，回到待机节目单
      v.awakened = false; v.syncWakePrompt?.();
      // 模型那边的会话也会记着上一位来宾说过的话：断开重连，换一个干净的会话
      if (wasReady) {
        try {
          v.disconnect?.();
          await v.ensureConnected();
          await v.capture();
          const box = document.getElementById('autoMic'); if (box) box.checked = !(t.site?.mic === 'hold');
          v.status?.('我在这里，说“你好，小D”就可以开始参观。');
        } catch (e) { v.status?.('语音重连失败，点一下屏幕重新开启：' + e.message); }
        v.syncWakePrompt?.();
      }
      v.log?.('系统', reason === 'button' ? '已重新开始' : '一段时间没有人，已回到开场');
      console.info('[新访客] 已复位：', reason);
    } finally {
      this.active = false; this.last = Date.now(); this.lastBusy = 0;
      this.resetting = false;
      this.resets = (this.resets || 0) + 1;
    }
  }
}
