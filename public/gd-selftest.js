// 自检（第十二轮，现场反馈 #10：多人一起改，改 A 坏 B）。
// 打开 ?selftest=1 自动跑一遍，屏幕左下角列出每一项是否通过，结果也在 window.LD_SELFTEST。
// 不需要百炼密钥、不联网：语音用本机的欢迎语录音（assets/tour/welcome.m4a）和合成噪声代替。
// 每次合并改动前、每台展厅电脑装好后都跑一遍；有一项不通过就不要上线。
import {SpeechVad} from './speech-vad.js';
import {loadSite} from './gd-site.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const CSS = `.gd-selftest{position:fixed;left:12px;bottom:12px;z-index:90;max-width:min(560px,calc(100vw - 24px));max-height:70vh;overflow:auto;padding:14px 16px;border-radius:14px;background:rgba(255,255,255,.97);color:#16181F;font:14px/1.6 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.25)}
.gd-selftest b{font-size:16px}.gd-selftest li{margin:3px 0}.gd-selftest .ok{color:#147D3C}.gd-selftest .no{color:#B42318;font-weight:600}.gd-selftest small{color:rgba(22,24,31,.6)}`;

export async function run(tour) {
  const v = tour.voice, results = [];
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  const box = document.createElement('section'); box.className = 'gd-selftest'; box.innerHTML = '<b>小D 自检</b> <small>运行中…</small><ol></ol>';
  document.body.append(box);
  const list = box.querySelector('ol');
  const check = (name, ok, note = '') => {
    results.push({name, ok: !!ok, note});
    const li = document.createElement('li'); li.className = ok ? 'ok' : 'no';
    li.textContent = `${ok ? '通过' : '不通过'} · ${name}${note ? '（' + note + '）' : ''}`; list.append(li);
    console[ok ? 'info' : 'warn']('[自检]', ok ? '通过' : '不通过', name, note);
  };
  const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, '出错：' + e.message); } };

  // 1 场地设置：不记上一位来宾
  await step('场地设置', async () => {
    try { localStorage.setItem('littled.gdRoute', 'government'); localStorage.setItem('littled.noisy', '1'); localStorage.setItem('littled.space', '2d'); } catch {}
    const site = await loadSite();
    const left = ['littled.gdRoute', 'littled.noisy', 'littled.space'].filter(k => { try { return localStorage.getItem(k) != null; } catch { return false; } });
    check('刷新后不带上一位来宾的路线、2D/3D、嘈杂模式', !left.length, left.length ? '还留着 ' + left.join('、') : '');
    check('场地设置已读入', !!site?.name && !!tour.site, `${site.name} · 路线 ${site.route || '默认'} · ${site.space} · 收音 ${site.mic} · ${site.resetAfterSeconds} 秒复位`);
  });

  // 2 人声检测模型
  const vad = new SpeechVad();
  let speech16 = null;
  await step('人声检测', async () => {
    const t0 = performance.now(); const ok = await vad.init();
    check('人声检测模型能在本机加载', ok, ok ? `${Math.round(performance.now() - t0)} 毫秒` : '加载失败，会退回音量判断');
    if (!ok) return;
    const chunks = (a, n = 1600) => { const out = []; for (let i = 0; i + n <= a.length; i += n) out.push(a.subarray(i, i + n)); return out; };
    const scoreAll = async a => { vad.reset(); const ps = []; for (const c of chunks(a)) ps.push(await vad.score(c)); return ps; };
    const noise = (sec, amp) => { const a = new Float32Array(16000 * sec); for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 2 - 1) * amp; return a; };
    // 噪声：嘈杂展厅的宽带噪声，音量比正常说话还大
    const pn = await scoreAll(noise(3, .12));
    const nHit = pn.filter(p => p >= .6).length / pn.length;
    check('持续噪声不会被当成有人说话', nHit < .1, `噪声里判为人声的比例 ${(nHit * 100).toFixed(0)}%`);
    // 人声：用本机的欢迎语录音
    const buf = await (await fetch(window.ldAsset ? window.ldAsset('./assets/tour/welcome.m4a') : './assets/tour/welcome.m4a')).arrayBuffer();
    const dec = await new OfflineAudioContext(1, 16000, 16000).decodeAudioData(buf);
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
    const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
    speech16 = (await off.startRendering()).getChannelData(0).slice(0, 16000 * 6);
    const ps = await scoreAll(speech16);
    const sHit = ps.filter(p => p >= .6).length / ps.length;
    check('正常说话能被认出来', sHit > .5, `人声段落判为人声的比例 ${(sHit * 100).toFixed(0)}%`);
    // 人声 + 噪声（信噪比约 6 分贝）
    const mix = speech16.map((x, i) => x + (Math.random() * 2 - 1) * .05);
    const pm = await scoreAll(mix);
    const mHit = pm.filter(p => p >= .6).length / pm.length;
    check('嘈杂背景下仍能认出说话', mHit > .35, `判为人声的比例 ${(mHit * 100).toFixed(0)}%`);
    const t1 = performance.now(); vad.reset(); for (const c of chunks(noise(1, .02))) await vad.score(c);
    check('人声检测够快', performance.now() - t1 < 400, `1 秒声音用 ${Math.round(performance.now() - t1)} 毫秒`);
  });

  // 3 说完多久送去识别：说 3 秒，后面跟着持续噪声，应在 1 秒内送出，而不是等到上限
  await step('说完就送出', async () => {
    if (!vad.ready || !speech16) return check('说完就送出（嘈杂环境）', false, '人声检测没加载，跳过');
    const sent = [], mock = {
      ready: true, ptt: false, tour: null, replySpeechActive: false, sources: new Set(), noisyRoom: false, ambient: .01, speechVad: vad, sent: 0,
      status() {}, armIdleReturn() {}, send(e) { sent.push({type: e.type, at: performance.now()}); }, sendChunk() { this.sent++; }
    };
    mock.endUtterance = v.endUtterance; mock.neuralChunk = v.neuralChunk;
    const mic = document.getElementById('autoMic'), was = mic?.checked; if (mic) mic.checked = true;
    vad.reset();
    const talk = speech16.slice(16000 * 1, 16000 * 4), tail = new Float32Array(16000 * 3).map(() => (Math.random() * 2 - 1) * .08);
    let speechEnd = 0;
    for (const [arr, isTail] of [[talk, false], [tail, true]]) {
      for (let i = 0; i + 1600 <= arr.length; i += 1600) {
        if (isTail && !speechEnd) speechEnd = performance.now();
        await mock.neuralChunk(arr.subarray(i, i + 1600));
        await wait(100);
      }
    }
    await wait(1000);
    if (mic) mic.checked = was;
    const commit = sent.find(e => e.type === 'input_audio_buffer.commit');
    const lag = commit ? commit.at - speechEnd : null;
    check('说完就送出（嘈杂环境）', commit && lag < 1500, commit ? `说完后 ${(lag / 1000).toFixed(1)} 秒送去识别（以前要等到 10 秒上限）` : '没有送出');
  });

  // 4 点一下只暂停，流程不断
  await step('点一下暂停', async () => {
    try { await v.audio(); } catch {}
    const ctx = v.ctx; if (!ctx) return check('点一下只暂停', false, '没有声音环境');
    const osc = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0.0001; osc.connect(g); g.connect(ctx.destination); osc.start();
    v.sources.add(osc); v.replySpeechActive = true;
    const old = tour.site.pauseResumeSeconds; tour.site.pauseResumeSeconds = 3;
    const token = tour.token;
    tour.tapPause();
    const paused = v.paused && !tour.pauser.el.hidden;
    check('说话时点一下：暂停并出现“继续”', paused, `声音状态 ${ctx.state}`);
    check('暂停不会取消正在进行的导览', tour.token === token);
    await wait(3600);
    check('几秒后自动接着讲', !v.paused && tour.pauser.el.hidden);
    tour.tapPause(); await wait(200);
    tour.pauser.el.querySelector('.go').click(); await wait(100);
    check('点“继续”接着讲', !v.paused && tour.token === token);
    tour.site.pauseResumeSeconds = old;
    osc.stop(); v.sources.delete(osc); v.replySpeechActive = false;
  });

  // 5 新访客复位：没人活动一段时间就清零；嘈杂收音不能挡住复位
  await step('新访客复位', async () => {
    const vis = tour.visitor;
    const setup = () => { v.awakened = true; tour.setRoute(Object.keys(tour.script?.routes || {}).find(r => r !== tour.site.route) || tour.route); tour.host?.asked?.add('测试问题'); if (v.gd) v.gd.focus = {current: {id: 'x', name: '测试'}, previous: null}; vis.active = true; vis.last = Date.now() - (tour.site.resetAfterSeconds + 5) * 1000; vis.lastBusy = 0; };
    const done = async () => { for (let i = 0; i < 60 && vis.resetting; i++) await wait(100); };
    setup(); v.autoTalking = true;               // 噪声把收音一直撑着
    const n0 = vis.resets || 0;
    vis.check(); await wait(50); await done();
    v.autoTalking = false;
    check('一段时间没人：整场清零（噪声不挡）', (vis.resets || 0) > n0 && !v.awakened);
    check('复位后路线回到场地默认', tour.route === (tour.script?.routes?.[tour.site.route] ? tour.site.route : tour.route), tour.route);
    check('复位后清掉上一位来宾的提问记录', !tour.host?.asked?.size && !v.gd?.focus?.current);
    setup(); vis.last = Date.now();
    vis.check(); await wait(50);
    check('有人刚说过话：不复位', !!v.awakened);
    const n1 = vis.resets || 0;
    vis.button.click(); await wait(50); await done();
    check('“重新开始”按钮一键清零', (vis.resets || 0) > n1 && !v.awakened);
  });

  const pass = results.every(r => r.ok);
  box.querySelector('small').textContent = pass ? `全部 ${results.length} 项通过` : `${results.filter(r => !r.ok).length} 项不通过，共 ${results.length} 项`;
  window.LD_SELFTEST = {pass, results, at: new Date().toISOString()};
  return window.LD_SELFTEST;
}
