// 在网页里自动走一遍小猪的各个动作，量每一步：ms = 点下去那段代码 + 排版花多久；first = 到下一帧画出来多久；gap = 之后 700ms 里最长的一帧
window.runBench = async (rounds = 5) => {
  const $ = s => document.querySelector(s), wait = ms => new Promise(r => setTimeout(r, ms));
  const res = {};
  const step = async (name, fn, watch = 700) => {
    await wait(60); await new Promise(requestAnimationFrame); await wait(4);
    const t0 = performance.now(); fn(); const t1 = performance.now();
    getComputedStyle($('#vcSendBtn')).opacity; document.body.offsetHeight; const t2 = performance.now();
    const first = await new Promise(r => requestAnimationFrame(() => setTimeout(() => r(performance.now() - t0))));
    let last = performance.now(), gap = 0, n = 0, run = true;
    const tick = t => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; n++; if (run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick); await wait(watch); run = false;
    const a = (res[name] = res[name] || { js: [], layout: [], first: [], gap: [], anims: 0 });
    a.js.push(t1 - t0); a.layout.push(t2 - t1); a.first.push(first); a.gap.push(gap);
  };
  const anims = name => { res[name].anims = document.getAnimations().filter(a => a.playState === 'running').length; };
  while ($('#voiceOpenBtn').disabled) await wait(50);
  localStorage.setItem('calorie_calc_voice_ready', '1'); localStorage.setItem('calorie_calc_voice_mode', 'text');
  localStorage.setItem('calorie_calc_kb_h', JSON.stringify({ [innerWidth]: 336 }));
  await wait(3200);
  const text = t => { const i = $('#vc_text'); i.value = t; i.dispatchEvent(new Event('input', { bubbles: true })); };
  const chat = async n => { for (let i = 0; i < n; i++) { text(i % 2 ? '分析一下最近一周' : '喝了一杯牛奶'); $('#vcSendBtn').click(); await wait(1500); } };
  for (const phase of ['空', '聊了20句']) {
    if (phase !== '空') { $('#voiceOpenBtn').click(); await wait(900); await chat(20); $('#voiceCloseBtn').click(); await wait(700); }
    for (let i = 0; i < rounds; i++) {
      await step(phase + ' 打开', () => $('#voiceOpenBtn').click());
      await step(phase + ' 键盘弹出', () => $('#vc_text').focus({ preventScroll: true }));
      await step(phase + ' 切到语音', () => $('#vcModeBtn').click());
      await step(phase + ' 切回键盘', () => $('#vcModeBtn').click());
      await step(phase + ' 键盘收起', () => $('#vc_text').blur());
      await step(phase + ' 关闭', () => $('#voiceCloseBtn').click());
    }
    if (phase === '空') continue;
    $('#voiceOpenBtn').click(); await wait(900);
    for (let i = 0; i < rounds; i++) {
      text('喝了一杯牛奶');
      await step('发一句', () => $('#vcSendBtn').click(), 600);
      const n = document.querySelectorAll('.vc-bubble').length; await wait(1600);
    }
    $('#voiceCloseBtn').click(); await wait(700);
  }
  const med = a => +a.slice().sort((x, y) => x - y)[a.length >> 1].toFixed(1), max = a => +Math.max(...a).toFixed(1);
  const out = {};
  for (const k in res) out[k] = { js: med(res[k].js), layout: med(res[k].layout), first: med(res[k].first), firstMax: max(res[k].first), gapMax: max(res[k].gap) };
  return out;
};
// 反复做同一个动作，给外面量 GPU 用。css：临时去掉某种效果，看它占多少。
window.prep = async () => {
  const $ = s => document.querySelector(s), wait = ms => new Promise(r => setTimeout(r, ms));
  while ($('#voiceOpenBtn').disabled) await wait(50);
  localStorage.setItem('calorie_calc_voice_ready', '1'); localStorage.setItem('calorie_calc_voice_mode', 'text');
  localStorage.setItem('calorie_calc_kb_h', JSON.stringify({ [innerWidth]: 300 }));
  await wait(3500); $('#voiceOpenBtn').click(); await wait(900);
  for (let i = 0; i < 4; i++) { const t = $('#vc_text'); t.value = '喝了一杯牛奶'; t.dispatchEvent(new Event('input', { bubbles: true })); $('#vcSendBtn').click(); await wait(1500); }
  $('#voiceCloseBtn').click(); await wait(600);
  return 'ok';
};
window.loop = async (kind, css, ms) => {
  const $ = s => document.querySelector(s), wait = t => new Promise(r => setTimeout(r, t));
  const st = document.createElement('style'); st.textContent = css || ''; document.head.appendChild(st);
  const end = performance.now() + ms; let n = 0;
  if (kind === 'openidle' || kind === 'mode') { $('#voiceOpenBtn').click(); await wait(700); }
  while (performance.now() < end) {
    if (kind === 'openclose') { $('#voiceOpenBtn').click(); await wait(600); $('#voiceCloseBtn').click(); await wait(400); }
    else if (kind === 'mode') { $('#vcModeBtn').click(); await wait(550); }
    else if (kind === 'scroll') { const t0 = performance.now(); await new Promise(r => requestAnimationFrame(r)); window.scrollTo(0, 250 + 250 * Math.sin(t0 / 300)); }
    else await wait(200);
    n++;
  }
  if (kind === 'openidle' || kind === 'mode') { document.activeElement.blur(); $('#voiceCloseBtn').click(); await wait(500); }
  window.scrollTo(0, 0); st.remove(); await wait(300);
  return n;
};
