// 人声检测（第十二轮，现场反馈 #1：嘈杂环境收声不可靠）。
// 用 Silero VAD v5 神经网络模型判断一段声音“是不是人在说话”，代替原来只看音量的判断。
// 模型和运行库都在本机（public/vendor/），不联网；浏览器里单线程运行，每 32 毫秒一帧，耗时约 1 毫秒。
// 输入：16 kHz 单声道浮点样本（采集工作线程每 100 毫秒送 1600 个）。输出：这一段里人声的最大概率 0–1。
const FRAME = 512, CONTEXT = 64;

export class SpeechVad {
  constructor({base = './vendor/'} = {}) {
    this.base = new URL(base, location.href).href;
    this.ready = false;
    this.failed = false;
    this.rest = new Float32Array(0);
    this.ctx = new Float32Array(CONTEXT);
  }

  async init() {
    if (this.ready || this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const ort = this.ort = await import(this.base + 'ort/ort.wasm.min.mjs');
        ort.env.wasm.wasmPaths = this.base + 'ort/';
        ort.env.wasm.numThreads = 1;          // 不需要跨域隔离
        ort.env.logLevel = 'error';
        const model = await (await fetch(this.base + 'silero/silero_vad_v5.onnx')).arrayBuffer();
        this.session = await ort.InferenceSession.create(model, {executionProviders: ['wasm']});
        this.sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
        this.reset();
        this.ready = true;
      } catch (e) {
        this.failed = true;
        console.warn('人声检测模型加载失败，改用音量判断：', e.message);
      }
      return this.ready;
    })();
    return this.loading;
  }

  reset() {
    if (!this.ort) return;
    this.state = new this.ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    this.ctx = new Float32Array(CONTEXT);
    this.rest = new Float32Array(0);
  }

  // 一段 16 kHz 样本 → 其中各帧人声概率的最大值（不足一帧的留到下一段）
  async score(samples) {
    if (!this.ready) return null;
    const all = new Float32Array(this.rest.length + samples.length);
    all.set(this.rest); all.set(samples, this.rest.length);
    let best = 0, i = 0;
    for (; i + FRAME <= all.length; i += FRAME) {
      const x = new Float32Array(CONTEXT + FRAME);
      x.set(this.ctx); x.set(all.subarray(i, i + FRAME), CONTEXT);
      this.ctx = all.slice(i + FRAME - CONTEXT, i + FRAME);
      const out = await this.session.run({input: new this.ort.Tensor('float32', x, [1, CONTEXT + FRAME]), state: this.state, sr: this.sr});
      this.state = out.stateN;
      const p = out.output.data[0];
      if (p > best) best = p;
    }
    this.rest = all.slice(i);
    this.last = best;
    return best;
  }
}
