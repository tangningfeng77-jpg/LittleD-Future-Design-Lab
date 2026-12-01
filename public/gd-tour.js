// 好设计导览、节目与控制的总调度。
// 第三阶段：导览里加一站“好设计”，按来宾路线逐段讲解。
// 第四轮：点按打断；节目（幻灯片）；节目单；待机显示节目单。
// 第五轮：节目单分频道（实验室 / 偏政府领导 / 偏企业 / 设计方法），路线即频道；三维展厅里小D 走到展板前开讲；
//        屏幕控制条、帮助卡、讲解员手机遥控；更多口令（从头讲、重讲这一页、跳到第几页、换频道、帮助）。
import {gdHandle, itemFacts} from './gooddesign.js';
import {affirm, negative} from './guide-flow.js';
import {SCENE_CHOICES} from './scene-choices.js';
import {DeckPlayer} from './gd-deck.js';
import {ProgrammeGuide, parseNumber} from './gd-guide.js';
import {Controls} from './gd-controls.js';
import {Host, deckFacts} from './gd-host.js';
import {TalkBar} from './gd-talkbar.js';
import {loadSite} from './gd-site.js';
import {PauseControl} from './gd-pause.js';
import {Visitor} from './gd-visitor.js';

const clean = s => String(s || '').normalize('NFKC').replace(/[\s，。！？、,.!?～~]/g, '');
const wait = ms => new Promise(r => setTimeout(r, ms));
const RESUME_KEY = 'littled.resume';   // 去企业访谈等整页应用前记一笔，回来时接着聊，不用再说“你好，小D”
const ASK_STOP = /^(请|那)?(你)?(带我|给我|带我们|给我们)?(看看|看一看|介绍|介绍一下|介绍下|参观|参观一下|了解|了解一下|了解下|讲讲|讲一讲|讲下|说说|说下)(一下)?好设计馆?(吧|呢|好吗)?$|^好设计馆?(是什么|是干什么的|介绍一下)(呀|呢)?$/;
const ASK_GUIDE = /^(节目单|看看节目单|打开节目单|节目表|全部展项|看全部展项|看看全部展项|展项|看看展项|有哪些展项|还有哪些展项|还有什么|还有啥|还能看什么|有哪些节目|有什么节目|还有哪些(节目|项目|内容)|还有什么(可以)?(看|讲)的?|都有什么(节目|项目|内容)?|看看有什么|有什么可以看的?|菜单|目录|频道)(呀|呢|吗)?$/;
const ASK_HELP = /^(帮助|怎么用|怎么玩|怎么操作|你能做什么|你会什么|我可以说什么|我能说什么|可以说什么|有哪些功能|有什么功能|使用说明|说明书)(呀|呢|吗)?$/;
const ACTIONISH = /看|播|放|讲|打开|换|下一|上一|回到|回去|停|暂停|继续|跳|去|带我|开始|结束|关|第|频道|节目|页|项目|展品|那个|这个|刚才|再|重新|帮我|帮助|算了|别|不要|想听|想了解|介绍/;
const LINES = {
  guide: '屏幕上是可以看的展项，分实验室、政府、企业、设计方法和互动体验几个频道。想看哪个，说第几个或者名字就可以；不在这里的，也可以直接问我。',
  after: '这个项目就讲到这里。屏幕上是全部展项，想接着看哪个，说第几个就可以。',
  help: '屏幕上是可以对我说的话。点一下我就会停下，再点一下接着讲。'
};

export class GdTour {
  constructor(voice) {
    this.voice = voice;
    this.script = null;
    this.running = false;
    this.offered = false;
    this.token = 0;
    this.greetTimer = null;
    this.attracting = false;
    this.guideShownAt = 0;
    this.route = this.initialRoute();
    const st = voice.gd;
    this.deck = new DeckPlayer(voice, st);
    this.deck.onState = () => { this.controls?.sync(); this.syncHall(); };
    setInterval(() => this.syncHall(), 1000);
    this.guide = new ProgrammeGuide(st);
    this.guide.onPick = it => { this.voice.log?.('你', `（点选）${it.title}`); this.startProgramme(it); };
    this.guide.onChange = () => this.controls?.sync();
    st.deck = this.deck;
    st.onKey = e => this.onKey(e);
    window.gdTour = this;   // 便于现场排查
    // 嘈杂环境：场地设置 site.json 的 noise，或网址 ?noise=high，或手机遥控切换（只对当前这一场有效）
    try { voice.noisyRoom = new URLSearchParams(location.search).get('noise') === 'high'; } catch {}
    // 主持人接管好设计环节时，不再追加实验室流程的固定引导语（提示由屏幕左侧的提示卡给出）
    if (typeof voice.nextStepGuidance === 'function') {
      const orig = voice.nextStepGuidance.bind(voice);
      voice.nextStepGuidance = () => (this.host?.waiting || this.running || (this.deck.deck && this.deck.active) || this.guide.isShowing) ? '' : orig();
    }
    if (st.screen) st.screen.onAppClosed = info => this.afterApp(info);
    this.bindTap();
  }

  async load() {
    this.site = await loadSite();
    this.voice.vadMode = this.site.vad;
    try { this.script = await (await fetch('./assets/tour/gooddesign-tour.json', {cache: 'no-store'})).json(); }
    catch { this.script = null; }
    this.applySite({first: true});
    this.mountRoutePicker();
    this.initHall();                       // 展厅不依赖网络，先搭起来
    await this.guide.load();
    this.guide.channel = this.guide.channelForRoute(this.route) || this.guide.channel;
    this.controls = new Controls(this);
    this.host = new Host(this);
    this.talk = new TalkBar(this);
    this.pauser = new PauseControl(this);
    this.visitor = new Visitor(this);
    this.host.setScript(this.script);
    this.warmLines();
    this.maybeResume();
    if (/[?&]selftest=1/.test(location.search)) setTimeout(() => import('./gd-selftest.js').then(m => m.run(this)), 1500);   // 第十二轮：自检
    return !!this.script;
  }

  // 三维展厅：等机器人加载完成后搭建；网址加 ?space=photo 保留照片背景
  // 空间：3D 展厅 / 2D 照片背景。左上角可随时切换，选择记在本机；地址 ?space=photo 或 ?space=3d 优先
  spacePref() { return this.site?.space === '2d' ? '2d' : '3d'; }   // 第十二轮：只看场地设置和网址，不记上一位来宾的选择

  // 场地设置 → 本场初始状态（开场时和新访客复位时都走这里）
  applySite({first = false} = {}) {
    const s = this.site || {}, v = this.voice;
    const routes = this.script?.routes || {};
    const route = routes[s.route] ? s.route : (this.script?.defaultRoute || Object.keys(routes)[0] || '');
    if (first) this.route = route; else if (route && route !== this.route) this.setRoute(route);
    v.noisyRoom = s.noise === 'high'; v.vad = null;
    this.micManual = s.noise !== 'auto' || s.mic === 'hold';
    if (s.mic === 'hold') { const box = document.getElementById('autoMic'); if (box) box.checked = false; }
    if (!first && this.space !== this.spacePref()) this.setSpace(this.spacePref());
  }

  initHall() {
    this.space = this.spacePref();
    this.mountSpaceSwitch();
    if (this.space === '3d') this.buildHall();
  }

  buildHall() {
    if (this.hallJob) return this.hallJob;
    const tryBuild = async (n = 0) => {
      const studio = window.robotStudio;
      if (!studio?.scene || !studio.robot) { if (n < 120) { await wait(500); return tryBuild(n + 1); } return null; }
      try {
        const {Hall} = await import('./gd-hall.js');
        this.hall = new Hall(studio, this.guide);
        this.hall.build();
        if (this.space === '3d') this.hall.enable();
        this.voice.update?.();
        return this.hall;
      } catch (e) { console.warn('三维展厅加载失败', e); this.hallJob = null; return null; }
    };
    return (this.hallJob = tryBuild());
  }

  async setSpace(mode) {
    mode = mode === '2d' ? '2d' : '3d';
    this.space = mode;
    this.renderSpaceSwitch();
    if (mode === '3d') { const h = await this.buildHall(); if (this.space === '3d') h?.enable(); }
    else this.hall?.disable();
    this.mediaKey = null;
    this.voice.update?.();
  }

  mountSpaceSwitch() {
    const box = this.spaceEl = document.createElement('div');
    box.className = 'gd-space'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', '空间');
    for (const [k, label, tip] of [['2d', '2D', '实验室照片'], ['3d', '3D', '三维展厅']]) {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.k = k; b.textContent = label; b.title = tip;
      b.onclick = () => this.setSpace(k); box.append(b);
    }
    // 主持人的左上角容器可能稍后才建好
    const place = (n = 0) => { const top = document.querySelector('.gd-top'); if (top) top.append(box); else if (n < 40) setTimeout(() => place(n + 1), 250); else document.querySelector('.viewport')?.append(box); };
    place(); this.renderSpaceSwitch();
  }

  renderSpaceSwitch() { for (const b of this.spaceEl?.children || []) b.setAttribute('aria-pressed', String(b.dataset.k === this.space)); }

  get routeConf() { return this.script?.routes?.[this.route] || Object.values(this.script?.routes || {})[0] || {}; }

  initialRoute() { return new URLSearchParams(location.search).get('route') || ''; }   // 最终以 applySite 为准

  setRoute(route) {
    if (!this.script?.routes?.[route]) return false;
    this.route = route;
    const sel = document.querySelector('.gd-route-select'); if (sel) sel.value = route;
    this.guide.channel = this.guide.channelForRoute(route) || this.guide.channel;
    this.warmLines();
    return true;
  }

  // 侧栏里给现场人员选路线（展厅模式下侧栏默认收起）
  mountRoutePicker() {
    const host = document.querySelector('.right');
    if (!host || !this.script) return;
    const box = document.createElement('details');
    box.innerHTML = '<summary>好设计导览路线</summary><label>来宾类型<select class="gd-route-select"></select></label><p>也可以在网址后加 ?route=government 或 ?route=enterprise。讲解员手机遥控：打开 remote.html，输入屏幕右下角的遥控码。</p>';
    const select = box.querySelector('select');
    for (const [id, r] of Object.entries(this.script.routes)) select.append(new Option(r.name, id, false, id === this.route));
    select.onchange = () => this.setRoute(select.value);
    host.append(box);
  }

  // 提前合成固定讲解，播放时不卡顿
  async warmLines() {
    try {
      const {requestFixedSpeech} = await import('./tour-flow.js');
      const v = this.voice.config().voice, model = this.voice.providerModel || 'qwen3.8-omni-flash-realtime';
      const r = this.routeConf, s = this.script || {};
      const beats = seg => [seg?.intro, ...((seg?.beats) || []).map(b => b.say)];
      const lines = [s.offer, s.bridge?.say, s.host?.continueLine, ...beats(s.intro), ...(r.segments || []).flatMap(beats), r.closing?.say, s.closing?.say, s.idle?.greeting, ...Object.values(LINES)].filter(Boolean);
      for (const t of lines) requestFixedSpeech(t, v, model, {background: true});
    } catch {}
  }

  offerText() {
    if (!this.script?.offer || !this.voice.gdEnabled) return '';
    this.offered = true;
    return this.script.offer;
  }

  // ---------- 打断与点选：点一下小D / 画面停下；点三维展厅里的展板开讲 ----------
  bindTap() {
    const host = document.querySelector('.viewport');
    if (!host) return;
    let down = null;
    host.addEventListener('pointerdown', e => { down = {x: e.clientX, y: e.clientY, t: performance.now()}; }, true);
    host.addEventListener('pointerup', e => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t; down = null;
      if (moved > 8 || dt > 450) return;                          // 拖动旋转视角不算
      if (e.target.closest('.gd-screen, .gd-ctrl, button, a, input, select, textarea, .right, .scene-choice')) return;
      const hit = this.hall?.pick(e.clientX, e.clientY);
      if (hit?.guideChannel && !this.isTalking()) { this.ripple(e.clientX, e.clientY); this.showGuide({channel: hit.guideChannel === 'route' ? this.guide.channelForRoute(this.route) : hit.guideChannel}); return; }
      this.tapPause(e.clientX, e.clientY);
    }, true);
  }

  isTalking() {
    const v = this.voice;
    return !!(v.replySpeechActive || v.responseId || v.pendingTurn || v.tour?.busy || this.running || this.deck.playing);
  }

  // 第十二轮：点一下画面只暂停（声音原地冻结），再点或几秒后继续；视频播放时点一下仍是跳过。真正打断走 interruptAll。
  tapPause(x, y) {
    const v = this.voice;
    if (v.paused) { this.pauser.resume(); return; }
    if (v.tour?.state === 'video') { v.tour.finishVideo?.('skipped'); if (x != null) this.ripple(x, y); return; }
    if (!this.isTalking()) { if (this.deck.paused && this.deck.active) this.deck.resume(); return; }
    this.pauser.pause();
    if (x != null) this.ripple(x, y);
    this.controls?.sync();
  }

  interruptAll(x, y) {
    const v = this.voice;
    if (!this.isTalking()) {
      if (this.deck.paused && this.deck.active) { this.deck.resume(); return; }  // 暂停中再点一下：继续
      return;
    }
    if (v.tour?.state === 'video') { v.tour.finishVideo?.('skipped'); if (x != null) this.ripple(x, y); return; }  // 跳过视频，接着进入场景选择
    this.cancel();
    if (this.deck.playing) this.deck.pause();
    v.interrupt?.({keepChoices: true});
    v.status?.('已打断 · 可以直接提问');
    if (x != null) this.ripple(x, y);
    this.controls?.sync();
  }

  ripple(x, y) {
    const r = document.createElement('span');
    r.className = 'gd-tap-ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
    document.body.append(r); setTimeout(() => r.remove(), 700);
  }

  onKey(e) {
    const k = e.key;
    if (this.deck.deck && this.deck.active) {
      if (k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown') { this.deck.next(); return true; }
      if (k === 'ArrowLeft' || k === 'PageUp' || k === 'ArrowUp') { this.deck.prev(); return true; }
      if (k === ' ' || k === 'b' || k === 'B' || k === '.') { this.deck.paused ? this.deck.resume() : this.deck.pause(); return true; }
      if (k === 'r' || k === 'R') { this.deck.replay(); return true; }
      if (k === 'Escape' || k === 'm' || k === 'M') { this.showGuide({say: false}); return true; }
      return false;
    }
    if (this.guide.isShowing) {
      if (/^[1-9]$/.test(k)) { const it = this.guide.chan().items.find(x => x.no === +k); if (it) { this.startProgramme(it); return true; } }
      if (k === 'ArrowRight' || k === 'ArrowLeft') { const ids = this.guide.channels.map(c => c.id), i = ids.indexOf(this.guide.channel); this.guide.show({channel: ids[(i + (k === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]}); return true; }
      if (k === 'Escape') { this.guide.hide(); return true; }
    }
    if (k === 'm' || k === 'M') { this.showGuide(); return true; }
    if (k === 'h' || k === 'H' || k === '?') { this.controls?.showHelp(); return true; }
    if ((k === 'b' || k === 'B' || k === '.' || (k === ' ' && !this.voice.gd?.screen?.isOpen)) && (this.isTalking() || this.voice.paused)) { this.tapPause(); return true; }
    return false;
  }

  // ---------- 节目 ----------
  showGuide({say = true, channel, mark} = {}) {
    if (!this.guide.items.length) return false;
    this.deck.stop();
    this.guide.show({channel: channel || this.guide.channel || this.guide.channelForRoute(this.route), mark});
    this.guideShownAt = Date.now();
    if (say) this.speak(LINES.guide, ++this.token);
    this.hall?.walkHome();
    return true;
  }

  async startProgramme(it) {
    const v = this.voice;
    this.cancel(); this.stopAttract({keepScreen: true});
    this.guide.visible = false;
    this.guide.channel = it.channel || this.guide.channel;
    this.current = it;
    v.status?.(`小D 正在走向「${it.title}」…`);
    if (this.hall) await Promise.race([this.hall.walkToItem(it), wait(9000)]);
    if (it.kind === 'lab-scene') {
      const scene = SCENE_CHOICES.find(s => s.id === it.scene);
      this.deck.stop(); v.gd?.screen?.close();
      if (scene) return v.respond('我想了解' + scene.title + '。', {sceneEntry: scene});
    } else if (it.kind === 'lab-project') {
      this.deck.stop(); v.gd?.screen?.close(); return v.enterProject?.();
    } else if (it.kind === 'gd-intro') {
      if (it.route) this.setRoute(it.route);
      this.deck.stop(); return this.run();
    } else if (it.kind === 'deck') {
      return this.playDeck(it.deck, it);
    } else if (it.kind === 'app') {
      return this.openApp(it);
    }
  }

  // 模型调用 open_app：嵌入的应用直接打开，由模型自己介绍；企业访谈等小D 说完这句话再整页过去
  appFromTool(id) {
    const it = this.guide.items.find(x => x.kind === 'app' && x.app === id);
    if (!it) return {error: '没有这个应用'};
    this.deck.stop();
    if (it.embed === false) {
      const u = new URL(it.url, this.voice.gd?.base || 'https://haoshejiguan.com'); u.searchParams.set('from', 'littled');
      this.markResume(it);
      this.navAfterSpeech(u.href);
      return {ok: true, about: it.say, note: '说一两句介绍（比如“我们这就去访谈间”），说完页面会自动进入访谈间，不要再追问问题。'};
    }
    try { this.voice.gd?.screen?.open([{url: it.url, title: it.title, interactive: true}]); } catch (e) { return {error: '应用暂时打不开：' + e.message}; }
    this.controls?.sync();
    return {ok: true, opened: it.title, about: it.say, note: '已在展示屏打开，来宾可以直接点着用。用一两句话说明怎么用，并提一句用完点右上角的“关闭”。'};
  }

  navAfterSpeech(href) {
    const v = this.voice, start = Date.now();
    clearInterval(this.navTimer);
    this.navTimer = setInterval(() => {
      const busy = v.responseId || v.awaitingTools || v.replySpeechActive || v.sources?.size;
      if ((Date.now() - start > 2500 && !busy) || Date.now() - start > 25000) { clearInterval(this.navTimer); location.href = href; }
    }, 400);
  }

  // 互动体验：能嵌入的应用在展示屏里打开，来宾可以直接点着用；企业访谈需要独占麦克风，小D 介绍完带来宾整页过去
  async openApp(it) {
    const v = this.voice, token = ++this.token;
    this.deck.stop();
    if (it.embed === false) {
      v.gd?.screen?.close();
      await this.speak(it.say || `我们去${it.title}。`, token);
      if (token !== this.token) return;
      const u = new URL(it.url, this.voice.gd?.base || 'https://haoshejiguan.com'); u.searchParams.set('from', 'littled');
      this.markResume(it);
      location.href = u.href;
      return;
    }
    try { v.gd?.screen?.open([{url: it.url, title: it.title, interactive: true}]); } catch (e) { v.status?.('应用暂时打不开：' + e.message); return; }
    this.controls?.sync();
    this.speak((it.say || '') + '用完点右上角的“关闭”，或者说“关掉屏幕”。', token);
  }

  // 本标签页记一笔（sessionStorage 只在这个标签页里，新开页面不受影响）
  markResume(it) {
    try { sessionStorage.setItem(RESUME_KEY, JSON.stringify({at: Date.now(), app: it.app, title: it.title, channel: it.channel || 'apps'})); } catch {}
  }

  // 从企业访谈等应用回来：跳过开场和唤醒，接上语音和麦克风，展示屏回到互动体验频道，说一句“欢迎回来”。
  // 浏览器不允许自动出声时（没有可沿用的点击），等来宾点一下屏幕或按一个键再接着。
  async maybeResume() {
    let r = null;
    try { r = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null'); sessionStorage.removeItem(RESUME_KEY); } catch { return; }
    if (!r || !(Date.now() - r.at < 3 * 3600e3)) return;
    const v = this.voice;
    v.awakened = true;
    if (v.tour) { v.tour.started = true; v.tour.welcomeDelivered = true; v.tour.guidanceDelivered = true; }
    v.syncWakePrompt?.();
    const go = async () => {
      this.resumeWaiting = false; this.resuming = true;
      try {
        // 等页面把知识库、场景目录装好再连，免得这一轮的模型说明缺资料
        for (const end = Date.now() + 15000; !v.sceneCatalog && Date.now() < end;) await wait(200);
        try { await v.ensureConnected(); } catch (e) {
          // 连不上就回到平常的“你好，小D”入口，不让来宾卡在“正在连接”
          v.status?.('语音暂时未开启：' + e.message);
          v.awakened = false;
          if (v.tour) { v.tour.started = false; v.tour.welcomeDelivered = false; v.tour.guidanceDelivered = false; }
          v.syncWakePrompt?.(); v.update?.();
          return;
        }
        try { await v.capture(); const box = document.getElementById('autoMic'); if (box) box.checked = this.site?.mic !== 'hold'; } catch (e) { v.status?.('麦克风暂时未开启：' + e.message); }
        v.update?.();
        this.showGuide({say: false, channel: r.channel});
        await this.speak(`欢迎回来！${String(r.title || '刚才').replace(/^小D\s*/, '')}聊得怎么样？还想看什么，或者有什么想问的，直接告诉我就可以。`, ++this.token);
      } finally { this.resuming = false; }
    };
    try { await Promise.race([v.audio(), wait(1500)]); } catch {}
    if (v.ctx?.state === 'running') return go();
    this.resumeWaiting = true;
    const once = () => { removeEventListener('pointerdown', once, true); removeEventListener('keydown', once, true); go(); };
    addEventListener('pointerdown', once, true); addEventListener('keydown', once, true);
  }

  // 互动应用关掉后接着聊：稍等一下，确认不是换成了别的节目、节目单或模型自己在说，问一句怎么样
  afterApp(info) {
    const v = this.voice, token = this.token;
    clearTimeout(this.afterAppTimer);
    this.afterAppTimer = setTimeout(() => {
      if (token !== this.token || this.attracting || this.running || v.gd?.screen?.isOpen || (this.deck.deck && this.deck.active)) return;
      if (!v.awakened || v.tour?.busy || v.responseId || v.pendingTurn || v.awaitingTools || v.replySpeechActive || v.sources?.size) return;
      const name = String(info?.title || '').replace(/^小D\s*/, '').trim();
      // 来宾刚把屏幕关掉，不再自己打开节目单；节目单频道先切到互动体验，说“节目单”就能接着挑
      this.guide.channel = 'apps';
      this.hall?.walkHome();
      this.speak(`${name ? '刚才的' + name + '，' : '刚才'}用得怎么样？想再试别的，说“还有什么”就可以；有什么想问的，也可以直接问我。`, ++this.token);
    }, 800);
  }

  async playDeck(id, it) {
    try {
      await this.deck.play(id, {onEnd: deck => {
        const ch = it?.channel && this.guide.chan(it.channel), next = ch ? ch.items[(ch.items.indexOf(it) + 1) % ch.items.length] : null;
        this.deckEnded(deck, it, next);
      }});
    } catch (e) { this.voice.status?.('讲解暂时打不开：' + e.message); }
    this.controls?.sync();
  }

  // 讲稿播完接着聊：最后一页留在屏幕上，邀请来宾就这个项目提问（提示卡列出讲稿自带的三个问题），
  // 并点出下一个节目；一分钟没人说话再安静地回到节目单。模型通过“当前讲到的项目”知道来宾问的是哪个。
  deckEnded(deck, it, next) {
    const token = ++this.token, v = this.voice;
    this.afterDeck = {deck, it, next, last: Date.now()};
    const q = (deck?.questions || [])[0];
    const name = String(it?.title || deck?.name || '这个项目').slice(0, 24);   // 节目单上的短名字比档案全称好念
    this.speak(`${name}就讲到这里。` + (q ? `想深入了解，或者有别的问题，都可以直接问我，比如“${q.replace(/[？?]$/, '')}”。` : '有什么想问的，都可以直接问我。')
      + (next ? `想看下一个“${next.title}”，说“下一个”就可以。` : '想看别的，说“还有什么”就可以。'), token);
    clearInterval(this.afterDeckTimer);
    this.afterDeckTimer = setInterval(() => {
      const a = this.afterDeck, d = this.deck;
      if (!a || d.deck !== a.deck || !d.active || d.playing) { if (this.afterDeck === a) this.afterDeck = null; clearInterval(this.afterDeckTimer); return; }
      if (this.isTalking() || v.autoTalking || v.ptt || v.responseId || v.pendingTurn || v.awaitingTools) a.last = Date.now();
      if (Date.now() - a.last > 60000) {
        this.afterDeck = null; clearInterval(this.afterDeckTimer);
        this.showGuide({say: false, channel: a.it?.channel, mark: a.next?.key});
      }
    }, 2000);
  }

  // 实验室场景讲完接着聊：场景介绍本身以一个顺着问的问题结尾（原小D 的引导），这里补两件事：
  // 记下同组的下一个展项，“下一个”就去那里（提示卡也列出来）；一分钟没人说话，安静地回到全部展项并标出下一个。
  sceneStarted(scene) {
    const it = this.guide.items.find(x => x.kind === 'lab-scene' && x.scene === scene.id);
    const ch = it && this.guide.chan(it.channel);
    const next = ch ? ch.items[(ch.items.indexOf(it) + 1) % ch.items.length] : null;
    if (it) this.current = it;   // “下一个 / 换一个”按同组顺序走
    const a = this.afterScene = {scene, it, next: next && next !== it ? next : null, last: Date.now()};
    clearInterval(this.afterSceneTimer);
    this.afterSceneTimer = setInterval(() => {
      const v = this.voice;
      const away = this.afterScene !== a || v.selectedScene !== a.scene || this.guide.isShowing || v.gd?.screen?.isOpen
        || (this.deck.deck && this.deck.active) || this.running || this.attracting || v.projectEntry?.panel?.hidden === false;
      if (away && Date.now() - a.last > 5000) { if (this.afterScene === a) this.afterScene = null; clearInterval(this.afterSceneTimer); return; }
      if (away || this.isTalking() || v.autoTalking || v.ptt || v.responseId || v.pendingTurn || v.awaitingTools || v.tour?.busy) a.last = Date.now();
      if (Date.now() - a.last > 60000) {
        this.afterScene = null; clearInterval(this.afterSceneTimer);
        this.showGuide({say: false, channel: a.it?.channel, mark: a.next?.key});
      }
    }, 2000);
  }

  // ---------- 讲解员手机遥控与控制条 ----------
  async remote(cmd, arg, fromRemote = false) {
    const v = this.voice, d = this.deck;
    if (fromRemote) v.log?.('遥控', {stop: '停止', toggle: '暂停/继续', next: '下一页', prev: '上一页', restart: '本页重讲', guide: '全部展项', channel: '换频道', play: '播放', tour: '开始导览', welcome: '开场欢迎', idle: '回到待机', say: String(arg || ''), help: '帮助', close: '关闭屏幕', home: '回到中间', nextpart: '下一部分', ask: '替来宾问提示问题', closing: '结束参观', bridge: '去看好设计馆', mic: '收音设置'}[cmd] || cmd);
    this.stopAttract({keepScreen: cmd !== 'idle'});
    switch (cmd) {
      case 'stop': this.interruptAll(); break;
      case 'toggle': if (d.deck && d.active && !v.paused) { d.paused ? d.resume() : d.pause(); } else if (this.isTalking() || v.paused) this.tapPause(); break;
      case 'next': if (d.deck && d.active) d.next(); else if (this.guide.isShowing) this.onKey({key: 'ArrowRight'}); break;
      case 'prev': if (d.deck && d.active) d.prev(); else if (this.guide.isShowing) this.onKey({key: 'ArrowLeft'}); break;
      case 'restart': if (d.deck) d.replay(); break;
      case 'guide': this.showGuide({say: !fromRemote}); break;
      case 'channel': if (this.guide.chan(arg)?.id === arg) this.showGuide({say: false, channel: arg}); break;
      case 'play': { const it = this.guide.byKey(arg); if (it) this.startProgramme(it); break; }
      case 'tour': if (this.setRoute(arg)) { d.stop(); this.run(); } break;
      case 'welcome': d.stop(); v.gd?.screen?.close(); this.hall?.walkHome(); v.respond('你好，小D'); break;
      case 'idle': this.visitor ? this.visitor.reset('remote') : (d.stop(), this.cancel(), v.interrupt?.({keepChoices: false}), this.hall?.walkHome(), v.returnToWelcome?.()); break;
      case 'say': if (typeof arg === 'string' && arg.trim()) v.respond(arg.trim()); break;
      case 'help': this.controls?.showHelp(); this.speak(LINES.help, ++this.token); break;
      case 'close': d.stop(); this.guide.visible = false; v.gd?.screen?.close(); break;
      case 'home': this.hall?.walkHome(); break;
      case 'nextpart': if (!this.host?.skip() && d.deck && d.active) d.next(); break;
      case 'ask': this.host?.ask(+arg || 0); break;
      case 'closing': this.host?.closing(); break;
      case 'bridge': this.host?.bridge(); break;
      case 'mic': {
        const v2 = this.voice, box = document.getElementById('autoMic');
        this.micManual = true;   // 讲解员手动设置过，对话条不再自动切换
        if (arg === 'off' && box) { box.checked = false; v2.status?.('自动收音已关闭，可用按住说话或遥控'); }
        if (arg === 'on' && box) { box.checked = true; v2.capture?.(); v2.status?.('自动收音已开启'); }
        if (arg === 'noisy' || arg === 'normal') { v2.noisyRoom = arg === 'noisy'; v2.vad = null; v2.status?.(v2.noisyRoom ? '已切换为嘈杂环境模式' : '已切换为安静环境模式'); }
        break;
      }
    }
    this.controls?.sync();
  }

  // voice.respond 开头调用：返回 true 表示已处理（不再交给模型）
  async intercept(text, {sceneEntry} = {}) {
    if (sceneEntry && this.voice.gdEnabled) this.sceneStarted(sceneEntry);
    if (!this.script || !this.voice.gdEnabled || sceneEntry || this.voice.tour?.state === 'video') { this.stopAttract(); return false; }
    const c = clean(text);
    this.visitor?.activity();   // 识别出的话、打字提问都算来宾活动
    this.host?.touch();
    if (this.host?.handle(c)) { this.voice.log?.('你', text); this.stopAttract({keepScreen: true}); return true; }
    if (this.running && !this.host?.waiting) this.cancel(); // 讲解中插话：停止当前段落（段落间答疑不打断流程）
    const handled = await this.command(c, text);
    this.stopAttract({keepScreen: handled});
    if (handled) { this.controls?.sync(); return true; }
    if ((this.offered && affirm(text)) || ASK_STOP.test(c)) {
      this.offered = false;
      this.voice.log('你', text);
      this.deck.stop();
      this.run();
      return true;
    }
    if (this.offered && negative(text)) this.offered = false;
    // 没有命中固定说法时，交给意图理解：听懂来宾想让小D 做什么，再执行
    if (ACTIONISH.test(c) && c.length <= 40 && await this.understandAndAct(c, text)) { this.controls?.sync(); return true; }
    if (this.deck.playing) this.deck.pause();   // 来宾提问：节目停在当前页，先回答
    // 让回答落在刚才讲的内容上
    const st = this.voice.gd;
    if (st && !st.pendingFacts) {
      if (this.host?.facts?.text) st.pendingFacts = `【来宾在问刚才讲的“${this.host.facts.title}”。优先依据这些内容回答，资料里没有的照实说：】\n${this.host.facts.text}`;
      else if (this.deck.deck && this.deck.active) st.pendingFacts = `【来宾在看“${this.deck.deck.name}”的讲解。优先依据讲解内容回答，资料里没有的照实说：】\n${deckFacts(this.deck.deck)}`;
    }
    return false;
  }

  cancel() { this.token++; this.running = false; }

  // 展厅氛围跟随讲解：节目播放时压暗环境、追光、墙面屏幕显示当前页配图；导览按路线配色
  syncHall() {
    const h = this.hall; if (!h?.on) return;
    const d = this.deck, v = this.voice;
    if (d.deck && d.active) {
      h.setTheme(this.current?.channel || this.guide.channelForRoute(this.route) || 'gov');
      h.setPresenting(!d.paused);
      const key = d.deck.id + ':' + d.index;
      if (key !== this.mediaKey) {
        this.mediaKey = key;
        const s = d.deck.slides[d.index] || {}, imgs = [s.image || d.deck.cover, ...d.deck.slides.map(x => x.image), d.deck.cover].filter(Boolean);
        h.showMedia([...new Set(imgs)], d.deck.name);
      }
      return;
    }
    if (this.mediaKey) { this.mediaKey = null; h.resetMedia(); }
    if (this.running || this.host?.waiting) { h.setTheme(this.guide.channelForRoute(this.route) || 'gov'); h.setPresenting(!!this.running && !this.host?.waiting && this.isTalking()); return; }
    h.setPresenting(false);
    h.setTheme(v.selectedScene ? 'lab' : this.guide.isShowing ? (this.guide.channel || 'idle') : 'idle');
  }

  // ---------- 意图理解：任意说法 → 动作 ----------
  intentContext() {
    const d = this.deck, h = this.host, v = this.voice, st = v.gd;
    return {
      mode: d.deck && d.active ? (this.afterDeck?.deck === d.deck ? 'programme_finished' : d.paused ? 'programme_paused' : 'programme_playing') : this.guide.isShowing ? 'guide' : h?.waiting ? 'host_pause_between_parts' : this.running ? 'host_presenting' : v.selectedScene ? 'lab_scene' : v.tour?.started ? 'lab_tour' : 'free',
      programme: d.deck ? {title: d.deck.name, page: d.index + 1, pages: d.deck.slides.length} : null,
      channel: this.guide.channel,
      programmes: this.guide.channels.map(c => ({channel: c.id, name: c.short || c.name, items: c.items.map(it => `${it.key}=${it.title}`)})),
      cues: h?.cues || [], act: ['开场', '实验室', '好设计馆', '自由点播', '收尾'][h?.act] || '',
      lab_scene: v.selectedScene?.title || null, route: this.route,
      recent_projects: [st?.focus?.current?.name, st?.focus?.previous?.name].filter(Boolean)
    };
  }

  async understandAndAct(c, raw) {
    let r;
    try {
      const resp = await fetch('api/gd?op=intent', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({text: raw, context: this.intentContext()}), signal: AbortSignal.timeout(3500)});
      r = await resp.json();
    } catch { return false; }
    if (!r?.action || r.action === 'answer' || (r.confidence && r.confidence < .5)) return false;
    const a = r.args || {}, d = this.deck, v = this.voice, log = () => v.log?.('你', raw);
    const deckOn = d.deck && d.active;
    switch (r.action) {
      case 'play': { const it = this.guide.byKey(String(a.key || '')); if (!it) return false; log(); this.startProgramme(it); return true; }
      case 'search_play': { const q = String(a.query || '').slice(0, 30); if (q.length < 2) return false; const res = await gdHandle('gd_search', {query: q, kind: 'all'}, v.gd); const id = res.projects?.[0]?.id || res.methods?.[0]?.research_id; if (!id) return false; log(); this.current = null; this.playDeck(id); return true; }
      case 'guide': log(); this.showGuide({channel: this.guide.chan(a.channel)?.id === a.channel ? a.channel : undefined}); return true;
      case 'next_page': if (deckOn) { log(); d.next(); return true; } if (this.host?.waiting || this.running) { log(); return this.host.skip(); } return false;
      case 'prev_page': if (deckOn) { log(); d.prev(); return true; } return false;
      case 'pause': case 'stop': log(); if (deckOn && !d.paused) d.pause(); else this.interruptAll(); return true;
      case 'resume': if (deckOn) { log(); d.resume(); return true; } if (this.host?.waiting) { log(); this.host.waiting.resolve(true); return true; } return false;
      case 'replay': if (d.deck) { log(); d.replay(); return true; } return false;
      case 'restart': if (d.deck) { log(); d.restartDeck(); return true; } return false;
      case 'goto_page': if (d.deck && +a.page > 0) { log(); d.goto(+a.page - 1); return true; } return false;
      case 'exit': log(); this.showGuide({say: false}); return true;
      case 'next_part': log(); if (this.host?.waiting) this.host.waiting.resolve(true); else if (!this.host?.skip()) this.showGuide({say: false}); return true;
      case 'skip': log(); return this.host?.skip() || true;
      case 'ask_cue': if (this.host?.cues?.[+a.n - 1]) { log(); this.host.ask(+a.n - 1); return true; } return false;
      case 'bridge': log(); this.host?.bridge(); return true;
      case 'route': if (this.setRoute(a.route)) { log(); d.stop(); this.run(); return true; } return false;
      case 'lab_scene': { const scene = SCENE_CHOICES.find(x => x.id === a.scene); if (!scene) return false; this.deck.stop(); v.gd?.screen?.close(); v.respond('我想了解' + scene.title + '。', {sceneEntry: scene}); return true; }
      case 'welcome': if (v.tour && !v.tour.started) { log(); d.stop(); v.gd?.screen?.close(); this.hall?.walkHome(); v.tour.start(); return true; } return false;
      case 'end_visit': log(); this.host?.closing(); return true;
      case 'compare': return this.command('这两个有什么关系', raw);
      case 'open_page': return this.command('看原网页', raw);
      case 'home': log(); this.hall?.walkHome(); return true;
      case 'help': log(); this.controls?.showHelp(); this.speak(LINES.help, ++this.token); return true;
    }
    return false;
  }

  // 口令：直接执行，不靠模型决定是否调用工具。返回 true 表示已处理完；
  // 对比之后把真实资料放进 pendingFacts 再交给模型讲解（返回 false）。
  async command(c, raw) {
    const st = this.voice.gd, screen = st?.screen;
    if (!screen) return false;
    const log = () => this.voice.log?.('你', raw);

    if (ASK_HELP.test(c)) { log(); this.controls?.showHelp(); this.speak(LINES.help, ++this.token); return true; }
    // 节目单与频道
    if (ASK_GUIDE.test(c)) { log(); this.showGuide(); return true; }
    const ch = /频道|路线|^(实验室|政府|企业|方法|设计方法)$/.test(c) ? (this.guide.pickChannel(c) || this.guide.pickChannel(c.replace(/(频道|路线)$/, ''))) : null;
    if (ch) { log(); if (ch.route) this.setRoute(ch.route); this.showGuide({say: false, channel: ch.id}); return true; }
    const recent = this.guide.isShowing || Date.now() - this.guideShownAt < 180000;
    if (recent && parseNumber(c)) { const it = this.guide.pick(c); if (it) { log(); this.startProgramme(it); return true; } }
    if (this.guide.isShowing) { const it = this.guide.pick(c); if (it) { log(); this.startProgramme(it); return true; } }

    // 正在播放的节目：继续、暂停、翻页、重讲、跳页、退出
    if (this.deck.deck && this.deck.active) {
      // 讲完以后说“继续 / 下一页”：去下一个节目，不再把最后一页重讲一遍
      if (this.afterDeck?.deck === this.deck.deck && /^(继续|接着(讲|说|播)?|继续(讲|说|播放?)|往下讲|然后呢|下一页|下一张|翻页)/.test(c)) { log(); const nx = this.afterDeck.next; if (nx) this.startProgramme(nx); else this.showGuide(); return true; }
      if (/^(继续|接着(讲|说|播)?|继续(讲|说|播放?)|往下讲|然后呢)/.test(c)) { log(); this.deck.resume(); return true; }
      if (/^(下一页|下一张|往下|往下翻|翻页|翻下一页)/.test(c)) { log(); this.deck.next(); return true; }
      if (/^(上一页|上一张|往上|往上翻|回到上一页|返回上一页)/.test(c)) { log(); this.deck.prev(); return true; }
      if (/^(重讲|再讲一遍|再说一遍|重说|重复一下|这一页再讲一遍|没听清)/.test(c)) { log(); this.deck.replay(); return true; }
      if (/^(从头讲|从头开始|从第一页|重新开始|重头讲)/.test(c)) { log(); this.deck.restartDeck(); return true; }
      const pg = c.match(/^(跳到|翻到|回到|看)?第?([0-9一二三四五六])页$/);
      if (pg) { log(); this.deck.goto(parseNumber(pg[2]) - 1); return true; }
      if (/^(停|暂停|停一下|先停一下|别说了|等一下|等等|安静)/.test(c)) { log(); this.deck.pause(); return true; }
      if (/^(退出|关掉|关闭|不看了|结束|返回)(节目|屏幕)?$/.test(c)) { log(); this.showGuide({say: false}); return true; }
    }
    if (/^(停|别说了|安静|先停一下|停一下)$/.test(c) && this.isTalking()) { log(); this.interruptAll(); return true; }

    // 网页（原始档案页）操作
    const pageOpen = screen.isOpen && !screen.state.pages[0]?.custom;
    const act = pageOpen && (/^(请|再|麻烦)?(往下|向下|下)(翻|滚|拉|看)|^下一页|^翻页|^往下$/.test(c) ? 'scroll_down'
      : /^(请|再)?(往上|向上|上)(翻|滚|拉|看)|^上一页|^往上$/.test(c) ? 'scroll_up'
      : /^(回到|返回)(顶部|开头|最上面)/.test(c) ? 'top'
      : /^(放大|大一点|字大一点|再大一点)/.test(c) ? 'zoom_in'
      : /^(缩小|小一点|再小一点)/.test(c) ? 'zoom_out' : '');
    if (act) { screen.control(act); this.voice.status?.('展示屏：' + {scroll_down: '往下翻', scroll_up: '往上翻', top: '回到顶部', zoom_in: '放大', zoom_out: '缩小'}[act]); return true; }
    if (screen.isOpen && /^(关掉|关闭|收起)(屏幕|展示屏|页面|网页|节目单|展项)?$|^(把)?(屏幕|页面|网页|节目单|展项)(关掉|关了|关闭|收起来)$/.test(c)) { this.deck.stop(); screen.close(); this.guide.visible = false; return true; }
    if (/^(打开|看看|看)(原|原始)?(网页|档案|档案页|项目档案|原网页)$/.test(c) && st.focus?.current) { log(); this.deck.stop(); await gdHandle('open_page', {target: st.focus.current.id}, st); return true; }
    if (/^(切换?到?|换成|改成|用)?(2d|二维|平面|照片)(版|版本|模式|背景)?$/i.test(c)) { log(); this.setSpace('2d'); return true; }
    if (/^(切换?到?|换成|改成|用)?(3d|三维|立体|展厅)(版|版本|模式|空间|展厅)?$/i.test(c)) { log(); this.setSpace('3d'); return true; }
    if (/^(回到中间|回来|回到原位|回到大厅中间)$/.test(c)) { log(); this.hall?.walkHome(); return true; }

    // 换项目：同频道下一个节目；否则在最近的检索结果里换
    if (/^(再)?(换一个|换个|下一个|再来一个|看下一个)/.test(c)) {
      const cur = this.current && this.guide.chan(this.current.channel);
      if (cur && cur.items.includes(this.current)) { log(); this.startProgramme(cur.items[(cur.items.indexOf(this.current) + 1) % cur.items.length]); return true; }
      if (st.list?.length) { log(); const i = st.list.findIndex(p => p.id === st.focus?.current?.id); this.playDeck(st.list[(i + 1) % st.list.length].id); return true; }
    }
    if (/^(回到|返回|再看)(刚才|上一个|前一个)|^上一个(项目|节目)?$/.test(c) && st.focus?.previous) { log(); this.playDeck(st.focus.previous.id); return true; }

    // 对比：并排卡片 + 交给模型讲解
    if (/(这两个|两个项目|它们|他们|两者).*(关系|关联|联系|区别|不同|相同|共同|比较)|有什么(关系|关联|联系)$/.test(c) && st.focus?.current && st.focus?.previous) {
      this.deck.stop();
      const r = await gdHandle('gd_relate', {}, st);
      if (r?.a && r?.b) {
        screen.showNode(compareNode(r.a, r.b), {label: '好设计馆 · 对比', title: `${r.a.name} × ${r.b.name}`});
        st.pendingFacts = `【展示屏上并排列出了两个项目。比较时只依据以下资料：从要解决的问题、关键技术或方法、使用场景比较，说出一个真正的共同点和一个关键差别。】\n${itemFacts(r.a)}\n${itemFacts(r.b)}`;
      }
      return false;
    }

    // “看看/讲讲/打开 + 名字”：节目单里有就播节目，否则在好设计馆里找这个项目或方法做成节目
    const m = c.match(/^(请)?(帮我|给我)?(打开|看看|讲讲|讲一讲|介绍一下|介绍下|播放|我想看|我要看|我想了解)(一下)?(.{2,24}?)(吧|呢|这个项目|项目)?$/);
    if (m && !/好设计馆?$|^屏幕|^节目单$|^(全部)?展项$/.test(m[5])) {
      const it = this.guide.pick(m[5]);
      if (it) { log(); this.startProgramme(it); return true; }
      if (/^(打开|讲讲|讲一讲|介绍一下|介绍下|播放|我想看|我要看)$/.test(m[3])) {
        const r = await gdHandle('gd_search', {query: m[5].replace(/^(那个|这个|关于)/, ''), kind: 'all'}, st);
        const target = r.projects?.[0]?.id || r.methods?.[0]?.research_id;
        if (target) { log(); this.current = null; this.playDeck(target); return true; }
      }
    }
    return false;
  }

  // 逐字朗读一段固定讲解，等它说完
  async speak(text, token) {
    const v = this.voice;
    v.interrupt?.({keepChoices: true});
    if (token !== this.token) return false;
    v.visualMode = 'off';
    v.guidanceSpokenForTurn = true;
    v.replyText = text;
    v.log('小D', text);
    v.queueReplySentence(text);
    v.finishReplySpeech();
    let limit = Date.now() + Math.max(6000, text.length * 320);
    await wait(400);
    while (token === this.token && v.replySpeechActive && Date.now() < limit) { await wait(200); if (v.paused) limit += 200; }   // 暂停的时间不算
    return token === this.token;
  }

  async open(target) {
    if (!target) return;
    try { await gdHandle('open_page', {target}, this.voice.gd); } catch (e) { console.warn('好设计导览打开页面失败', e.message); }
  }

  // 好设计馆环节：由主持人按路线逐段讲解（网页高亮或节目），每段之后答疑；讲完回到节目单
  async run() {
    const token = ++this.token;
    this.running = true;
    this.voice.status?.(`好设计导览 · ${this.routeConf.name}`);
    this.controls?.sync();
    try {
      const ok = await this.host.runRoute(token);
      if (!ok || token !== this.token) return;
      const route = this.routeConf;
      this.deck.stop();
      this.guide.show({channel: this.guide.channelForRoute(this.route)});
      this.guideShownAt = Date.now();
      this.hall?.walkHome();
      if (route.closing?.say) await this.speak(route.closing.say, token);
      if (this.voice.gd) this.voice.gd.tourDone = true;
    } finally {
      if (token === this.token) this.running = false;
      this.controls?.sync();
    }
  }

  // 待机：展示屏显示节目单（像电视节目表），隔一段时间招呼一次；有人说话或唤醒时停止
  startAttract() {
    const idle = this.script?.idle;
    if (!idle || !this.voice.gdEnabled || !this.voice.gd?.screen || this.attracting) return;
    this.attracting = true;
    this.deck.stop();
    this.hall?.walkHome();
    this.guide.show({channel: this.guide.channelForRoute(this.route) || this.guide.channel});
    this.guideShownAt = Date.now();
    if (idle.greetEverySeconds > 0 && idle.greeting) {
      const greet = () => {
        if (!this.attracting) return;
        const v = this.voice;
        if (!v.replySpeechActive && !v.responseId && !v.tour?.busy) this.speak(idle.greeting, ++this.token);
        this.greetTimer = setTimeout(greet, idle.greetEverySeconds * 1000);
      };
      this.greetTimer = setTimeout(greet, idle.greetEverySeconds * 1000);
    }
    this.controls?.sync();
  }

  stopAttract({keepScreen = false} = {}) {
    if (!this.attracting) return;
    this.attracting = false;
    clearTimeout(this.greetTimer);
    if (!keepScreen) { this.guide.visible = false; this.voice.gd?.screen?.close(); }
  }
}

function compareNode(a, b) {
  const root = document.createElement('div'); root.className = 'gd-compare';
  for (const it of [a, b]) {
    const col = document.createElement('section'); col.className = 'gd-compare-col';
    if (it.cover) { const pic = document.createElement('div'); pic.className = 'gd-compare-pic'; pic.style.backgroundImage = `url("${it.cover}")`; col.append(pic); }
    const h = document.createElement('h3'); h.textContent = it.name;
    const meta = document.createElement('p'); meta.className = 'gd-compare-meta'; meta.textContent = `${it.year} 中国好设计${it.award} · ${it.unit || ''}`;
    const sum = document.createElement('p'); sum.textContent = String(it.summary || '').slice(0, 150);
    col.append(h, meta, sum); root.append(col);
  }
  return root;
}
