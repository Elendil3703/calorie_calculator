// node shots.js old new ：各个状态的截图 + 动画中间帧
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  await Promise.all(process.argv.slice(2).map(async name => {
    const c = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true, colorScheme: 'light', permissions: ['microphone'] });
    const p = await c.newPage(); p.on('pageerror', e => console.log(name, 'ERR', e.message));
    await p.addInitScript(() => { localStorage.setItem('calorie_calc_voice_ready', '1'); localStorage.setItem('calorie_calc_voice_mode', 'text'); localStorage.setItem('calorie_calc_kb_h', JSON.stringify({ [innerWidth]: 300 })); });
    await p.goto(`http://localhost:8123/${name}/index.html`); await p.waitForFunction(() => !document.querySelector('#voiceOpenBtn').disabled); await p.waitForTimeout(3200);
    const shot = n => p.screenshot({ path: `/tmp/shots/${name}-${n}.png` });
    // 停在动画的第 ms 毫秒截图
    const freeze = async (n, fn, ms) => { await p.evaluate(({ fn, ms }) => { eval(fn); document.body.offsetHeight; document.getAnimations().forEach(a => { a.pause(); a.currentTime = ms; }); }, { fn, ms }); await shot(n); await p.evaluate(() => document.getAnimations().forEach(a => a.play())); await p.waitForTimeout(1300); };
    const q = s => `document.querySelector('${s}')`;
    await shot('0home');
    await freeze('1opening', `${q('#voiceOpenBtn')}.click()`, 120); await shot('2open');
    for (const t of ['喝了一杯牛奶', '分析一下']) { await p.fill('#vc_text', t); await p.click('#vcSendBtn'); await p.waitForTimeout(1900); }
    await p.evaluate(() => document.activeElement.blur()); await p.waitForTimeout(1600); await shot('3long');
    await freeze('4kb-up', `${q('#vc_text')}.focus({preventScroll:true})`, 60);
    await p.evaluate(() => { document.activeElement.blur(); }); await p.waitForTimeout(700);
    await freeze('5to-voice', `${q('#vcModeBtn')}.click()`, 60); await shot('6voice');
    await freeze('7to-text', `${q('#vcModeBtn')}.click()`, 60);
    await p.evaluate(() => { document.activeElement.blur(); }); await p.waitForTimeout(700); await shot('8text');
    await freeze('9closing', `${q('#voiceCloseBtn')}.click()`, 120); await shot('a-closed');
  }));
  await b.close();
})();
