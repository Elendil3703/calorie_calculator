// node strip.js <名字>：每个动作拍 4 格（第 1、50、120、260 毫秒）
const { chromium } = require('playwright'); const { execSync } = require('child_process'); const name = process.argv[2];
(async () => {
  const b = await chromium.launch(); const acts = {
    kbup: [`document.querySelector('#vc_text').focus({preventScroll:true})`, ''],
    kbdown: [`document.activeElement.blur()`, `document.querySelector('#vc_text').focus({preventScroll:true})`],
    totext: [`document.querySelector('#vcModeBtn').click()`, `document.querySelector('#vcModeBtn').click()`],
    reply: [`R()`, ''],
  };
  await Promise.all(Object.entries(acts).map(async ([k, [fn, pre]]) => {
    const c = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true });
    const p = await c.newPage(); p.on('pageerror', e => console.log('ERR', e.message));
    await p.addInitScript(() => { localStorage.setItem('calorie_calc_voice_ready', '1'); localStorage.setItem('calorie_calc_kb_h', JSON.stringify({ 393: 300, 1100: 0 })); });
    await p.goto(`http://localhost:8123/${name}/index.html`); await p.waitForFunction(() => !document.querySelector('#voiceOpenBtn').disabled); await p.waitForTimeout(3000);
    await p.evaluate(() => { document.querySelector('#voiceOpenBtn').click(); }); await p.waitForTimeout(800);
    const say = t => p.evaluate(t => { const i = document.querySelector('#vc_text'); i.value = t; i.dispatchEvent(new Event('input')); document.querySelector('#vcSendBtn').click(); }, t);
    if (k !== 'reply') { await say('喝了一杯牛奶'); await p.waitForTimeout(1700); await say('分析'); await p.waitForTimeout(1700); }
    const frames = async () => { for (const t of [1, 50, 120, 260]) { await p.evaluate(t => { document.getAnimations().forEach(a => { if (a.playState !== 'finished') { a.pause(); a.currentTime = t; } }); }, t); await p.screenshot({ path: `/tmp/shots/s-${k}-${String(t).padStart(3, 0)}.png` }); } };
    if (k === 'reply') {
      await p.evaluate(() => { window.hit = new Promise(r => new MutationObserver(() => { if (document.querySelector('.vc-long')) { document.getAnimations().forEach(a => a.pause()); r(); } }).observe(document.querySelector('#vc_log'), { childList: true, subtree: true })); });
      await say('分析'); await p.evaluate(() => window.hit);
    } else { if (pre) { await p.evaluate(pre); await p.waitForTimeout(600); } await p.evaluate(fn); await p.evaluate(() => document.body.offsetHeight); }
    await frames();
  }));
  await b.close();
  execSync(`cd /tmp/shots && montage s-kbup-*.png s-kbdown-*.png s-totext-*.png s-reply-*.png -tile 8x -geometry 235x+3+3 strip-${name}.png`);
})();
