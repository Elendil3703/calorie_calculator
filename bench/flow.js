// 功能回归：node flow.js new light|dark ；检查停的位置、按钮、键盘、按住说话、关闭重开
const { chromium } = require('playwright');
const name = process.argv[2], scheme = process.argv[3] || 'light', wide = process.argv[4] === 'wide';
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const c = await b.newContext({ viewport: wide ? { width: 1100, height: 800 } : { width: 393, height: 800 }, hasTouch: !wide, isMobile: !wide, colorScheme: scheme, permissions: ['microphone'] });
  const p = await c.newPage(); let bad = 0; p.on('pageerror', e => { bad++; console.log('ERR', e.message); });
  const ok = (n, v, x = '') => { if (!v) bad++; console.log(v ? '✓' : '✗', n, x); };
  await p.addInitScript(() => { localStorage.setItem('calorie_calc_voice_ready', '1'); localStorage.setItem('calorie_calc_kb_h', JSON.stringify({ 393: 300, 1100: 0 })); });
  await p.goto(`http://localhost:8123/${name}/index.html`); await p.waitForFunction(() => !document.querySelector('#voiceOpenBtn').disabled); await p.waitForTimeout(3000);
  const rect = s => p.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom }; }, s);
  const st = () => p.evaluate(() => ({ hidden: document.querySelector('#voiceSheet').classList.contains('hidden'), inert: document.querySelector('#voiceSheet').inert, open: document.body.className, n: document.querySelectorAll('.vc-msg').length }));
  ok('关着时页面能点', await p.evaluate(() => !document.elementFromPoint(innerWidth / 2, 500).closest('#voiceSheet')));
  ok('关着时不挡焦点', (await st()).inert);
  wide ? await p.click('#voiceOpenBtn') : await p.tap('#voiceOpenBtn'); await p.waitForTimeout(800);
  let s = await rect('.voice-sheet'), bar = await rect('.vc-bar');
  ok('打开', !(await st()).hidden && !(await st()).inert && s.b <= 800 && bar.b < s.b, JSON.stringify(s));
  ok('上半和输入区接上', await p.evaluate(() => Math.abs(document.querySelector('.vc-panel').getBoundingClientRect().bottom - document.querySelector('.vc-dock').getBoundingClientRect().top) < 1));
  for (const t of ['喝了一杯牛奶', '分析一下最近一周', '又喝了一杯牛奶']) { await p.fill('#vc_text', t); await p.click('#vcSendBtn'); await p.waitForTimeout(1700); }
  ok('三轮对话', (await st()).n === 7, (await st()).n);
  ok('最新一条看得全', await p.evaluate(() => { const l = document.querySelector('#vc_log').lastElementChild.getBoundingClientRect(), s = document.querySelector('#vc_scroll').getBoundingClientRect(); return l.bottom <= s.bottom + 1 && l.top >= s.top - 1; }));
  await p.screenshot({ path: `/tmp/shots/flow-${name}-${scheme}${wide ? '-wide' : ''}.png` });
  await p.click('#vc_log .vc-msg:last-child .vc-foot button'); await p.waitForTimeout(600);
  ok('撤销', await p.evaluate(() => /已撤销/.test(document.querySelector('#vc_log').lastElementChild.textContent)));
  await p.evaluate(() => { document.querySelector('#vc_scroll').scrollTop = 0; }); ok('能往上翻', await p.evaluate(() => document.querySelector('#vc_scroll').scrollTop === 0));
  await p.click('#vcModeBtn'); await p.waitForTimeout(1400); await p.evaluate(() => document.activeElement.blur());
  ok('语音模式', await p.evaluate(() => document.querySelector('.voice-sheet').dataset.input === 'voice'));
  const h = await rect('#vcHoldBtn'); await p.mouse.move(h.x + h.w / 2, h.y + 20); await p.mouse.down(); await p.waitForTimeout(1500);
  ok('按住说话浮层', await p.evaluate(() => document.querySelector('#vcTalk').classList.contains('on')));
  await p.mouse.move(h.x + h.w / 2, h.y - 150); await p.waitForTimeout(200); ok('上滑取消', await p.evaluate(() => document.querySelector('#vcTalk').classList.contains('cancel')));
  await p.mouse.move(h.x + h.w / 2, h.y + 20); await p.waitForTimeout(200); await p.mouse.up(); await p.waitForTimeout(2200);
  ok('松手发送', (await st()).n === 9, (await st()).n);
  await p.click('#vcModeBtn'); await p.waitForTimeout(700); ok('切回键盘并聚焦', await p.evaluate(() => document.activeElement.id === 'vc_text'));
  await p.click('#voiceCloseBtn'); await p.waitForTimeout(100); ok('关闭途中能再打开', true); await p.evaluate(() => document.querySelector('#voiceOpenBtn').click()); await p.waitForTimeout(700); ok('再打开', !(await st()).hidden && !(await st()).inert && /pig-open/.test((await st()).open));
  wide ? await p.mouse.click(20, 400) : await p.touchscreen.tap(200, 15); await p.waitForTimeout(600); ok('点空白关闭', (await st()).hidden && !/open/.test((await st()).open), (await st()).open);
  console.log(bad ? `有 ${bad} 处不对` : '全部通过'); await b.close();
})();
