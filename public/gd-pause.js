// 点一下只暂停（第十二轮，现场反馈 #6：一点就断，主流程不再往下讲）。
// 暂停时整段声音（讲解、回答、开场欢迎）原地冻结；“继续”从停下的地方接着讲，几秒没人操作自动继续。
// 真要打断，用“我要提问”、遥控“停止”或说“停”。
const CSS = `.gd-pause{position:fixed;inset:0;z-index:60;display:grid;place-items:center;background:rgba(10,12,24,.28);backdrop-filter:blur(2px)}
.gd-pause[hidden]{display:none}
.gd-pause-card{display:grid;gap:14px;justify-items:center;min-width:280px;padding:26px 30px;border-radius:22px;background:rgba(255,255,255,.96);color:#16181F;box-shadow:0 18px 60px rgba(0,0,0,.25);font-family:inherit}
.gd-pause-card b{font-size:26px;letter-spacing:.06em}
.gd-pause-card small{font-size:15px;color:rgba(22,24,31,.62)}
.gd-pause-card .row{display:flex;gap:12px}
.gd-pause-card button{font:inherit;font-size:20px;padding:12px 26px;border-radius:999px;border:1px solid rgba(22,24,31,.18);background:#fff;color:#16181F;cursor:pointer}
.gd-pause-card button.go{background:#5A4FE6;border-color:#5A4FE6;color:#fff;font-weight:600}`;

export class PauseControl {
  constructor(tour) {
    this.tour = tour; this.v = tour.voice;
    const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
    const el = this.el = document.createElement('div');
    el.className = 'gd-pause'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '已暂停');
    el.innerHTML = '<div class="gd-pause-card"><b>已暂停</b><small class="gd-pause-left"></small><div class="row"><button type="button" class="go">继续</button><button type="button" class="ask">我要提问</button></div></div>';
    el.querySelector('.go').onclick = e => { e.stopPropagation(); this.resume(); };
    el.querySelector('.ask').onclick = e => { e.stopPropagation(); this.ask(); };
    el.addEventListener('pointerup', e => { if (e.target === el) this.resume(); });   // 点空白处也是继续
    document.body.append(el);
  }

  get seconds() { return Math.max(3, +(this.tour.site?.pauseResumeSeconds ?? 8)); }
  get paused() { return !!this.v.paused; }

  pause() {
    const v = this.v;
    if (v.paused) return;
    v.paused = true;
    v.pauseGate = new Promise(r => { this.release = r; });
    try { v.ctx?.suspend(); } catch {}
    this.left = this.seconds; this.render();
    this.el.hidden = false;
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (--this.left <= 0) this.resume(); else this.render(); }, 1000);
    v.status?.('已暂停 · 点“继续”接着讲');
    this.tour.controls?.sync();
  }

  render() { this.el.querySelector('.gd-pause-left').textContent = `${this.left} 秒后自动继续`; }

  resume() {
    const v = this.v;
    clearInterval(this.timer);
    this.el.hidden = true;
    if (!v.paused) return;
    v.paused = false;
    try { v.ctx?.resume(); } catch {}
    this.release?.(); this.release = null; v.pauseGate = null;
    v.status?.('接着讲');
    this.tour.controls?.sync();
  }

  // 真要提问：停下当前这段，开始听
  ask() {
    this.resume();
    this.tour.interruptAll();
    this.v.status?.('请说出你的问题');
  }
}
