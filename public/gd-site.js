// 场地设置（第十二轮，现场反馈 #2 #3 #10）：麦克风方式、2D/3D、默认路线等只从 site.json 和网址参数来，
// 不再把上一位来宾的选择记在浏览器里——刷新网页一定是全新状态。
export const SITE_DEFAULTS = {name: '默认场地', route: '', space: '3d', noise: 'auto', mic: 'auto', vad: 'model', resetAfterSeconds: 45, pauseResumeSeconds: 8};

// 以前记在浏览器里的来宾状态：一律清掉（遥控配对码、角色设定等设备设置不动）
const VISITOR_KEYS = ['littled.gdRoute', 'littled.space', 'littled.noisy'];
export function clearVisitorStorage() {
  for (const k of VISITOR_KEYS) { try { localStorage.removeItem(k); } catch {} }
}

export async function loadSite() {
  let file = {};
  try { const r = await fetch('./site.json', {cache: 'no-store'}); if (r.ok) file = await r.json(); } catch {}
  const site = {...SITE_DEFAULTS};
  for (const k of Object.keys(SITE_DEFAULTS)) if (file[k] != null && file[k] !== '') site[k] = file[k];
  const q = new URLSearchParams(location.search);
  if (q.get('route')) site.route = q.get('route');
  if (q.get('space')) site.space = /^(photo|2d)$/i.test(q.get('space')) ? '2d' : '3d';
  if (q.get('noise')) site.noise = q.get('noise') === 'high' ? 'high' : q.get('noise') === 'normal' ? 'normal' : 'auto';
  if (q.get('mic')) site.mic = q.get('mic') === 'hold' ? 'hold' : 'auto';
  if (q.get('vad')) site.vad = q.get('vad') === 'volume' ? 'volume' : 'model';
  if (+q.get('reset') > 0) site.resetAfterSeconds = +q.get('reset');
  if (+q.get('resume') > 0) site.pauseResumeSeconds = +q.get('resume');
  site.space = site.space === '2d' ? '2d' : '3d';
  clearVisitorStorage();
  window.LD_SITE = site;
  return site;
}
