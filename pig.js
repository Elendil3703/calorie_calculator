/* 小猪彩蛋：每次只出现一只小猪，按 PIGS 顺序轮换，从页面上、左、右三边
   随机位置滑进来，整只停在屏幕内，待几秒再缩回去，隔一会儿换下一只。
   不从底边出来，左右两边也不落到底部那一条：那里是标签栏和语音按钮（按钮上已经有一只小猪）。
   完全独立于 app.js —— 想整体移除时删掉 index.html 里对应的 <script> 即可。
   PIGS 里每个图片一只小猪；数组留空则退回 🐷 emoji。 */
(() => {
  const PIGS = ['pig.png?v=20260707a', 'pig2.png?v=20260707c'];

  const style = document.createElement('style');
  style.textContent = `
    .pig-sprite {
      position: fixed;
      z-index: 50; /* 低于 .overlay(100) / #initOverlay(200)，登录和弹窗永远盖住它 */
      pointer-events: none;
      user-select: none;
      transition: transform 0.7s cubic-bezier(.34, 1.56, .64, 1);
      filter: drop-shadow(0 2px 5px rgba(0, 0, 0, .18));
    }
    .pig-sprite .pig-inner {
      display: block;
      font-size: 46px;
      line-height: 1;
      animation: pig-wiggle 1.6s ease-in-out infinite;
    }
    .pig-sprite .pig-inner img {
      height: 96px;
      width: auto;
      max-width: 150px;
      object-fit: contain;
      display: block;
    }
    @keyframes pig-wiggle {
      0%, 100% { transform: rotate(-4deg); }
      50%      { transform: rotate(4deg); }
    }
    @media (prefers-reduced-motion: reduce) {
      .pig-sprite { transition: none; }
      .pig-sprite .pig-inner { animation: none; }
    }
  `;
  document.head.appendChild(style);

  /* 缩回时整个移出屏幕外（fixed 元素不会撑出滚动条），探头时整只都在屏幕内 */
  const HIDDEN = {
    top: 'translateY(-130%)',
    left: 'translateX(-130%)',
    right: 'translateX(130%)',
  };
  const EDGES = ['top', 'right', 'left'];
  /* 小猪最低能到哪：标签栏顶边再往上留一点空隙。直接量标签栏，手机底部安全区也就算进去了；
     页面上没有标签栏时按 96px 留。 */
  const bottomLimit = (vh) => {
    const bar = document.querySelector('.tabbar');
    const top = bar ? bar.getBoundingClientRect().top : 0;
    return (top > 0 ? top : vh - 86) - 10;
  };

  const rand = (a, b) => a + Math.random() * (b - a);

  const sprites = (PIGS.length ? PIGS : ['']).map(src => {
    const el = document.createElement('div');
    el.className = 'pig-sprite';
    const inner = document.createElement('span');
    inner.className = 'pig-inner';
    if (src) {
      const img = document.createElement('img');
      img.dataset.src = src; // 轮到它出场前才加载，不和首屏抢带宽
      img.alt = '小猪';
      img.decoding = 'async';
      inner.appendChild(img);
    } else {
      inner.textContent = '🐷';
    }
    el.appendChild(inner);
    /* 初始先藏在屏幕外，轮到它才出场 */
    el.style.transform = 'translateY(200vh)';
    document.body.appendChild(el);
    return el;
  });

  let turn = 0; // 按顺序轮换：0, 1, 0, 1, …

  function round() {
    // 小猪面板开着时先不出来：它在玻璃按钮底下动，模糊要跟着每帧重算，会拖慢面板的动画
    if (document.body.classList.contains('pig-open')) { setTimeout(round, 1500); return; }
    const el = sprites[turn];
    turn = (turn + 1) % sprites.length;
    const img = el.querySelector('img[data-src]');
    if (img) {
      img.src = img.dataset.src;
      img.removeAttribute('data-src');
      // 图片还没解码好就先等它，免得探出一只空框
      if (!img.complete) { img.addEventListener('load', round.bind(null), { once: true }); turn = (turn + sprites.length - 1) % sprites.length; return; }
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = el.offsetWidth || 100;
    const h = el.offsetHeight || 100;

    const edge = EDGES[Math.floor(Math.random() * EDGES.length)];
    let x, y;
    if (edge === 'top') {
      x = rand(8, Math.max(9, vw - w - 8));
      y = 0;
    } else {
      x = edge === 'left' ? 0 : vw - w;
      y = rand(60, Math.max(61, bottomLimit(vh) - h));
    }

    el.style.top = y + 'px';
    el.style.left = x + 'px';
    el.style.right = el.style.bottom = 'auto';

    /* 先无动画地挪到屏幕外的起点，强制 reflow 后再滑入到完全露出 */
    el.style.transition = 'none';
    el.style.transform = HIDDEN[edge];
    el.getBoundingClientRect();
    el.style.transition = '';
    el.style.transform = 'translate(0, 0)';

    /* 待几秒缩回，隔一会儿换下一只 */
    setTimeout(() => {
      el.style.transform = HIDDEN[edge];
      setTimeout(() => setTimeout(round, rand(2500, 7000)), 900);
    }, rand(3200, 5500));
  }

  // 等页面加载完、浏览器空闲时再开始
  window.addEventListener('load', () => setTimeout(round, 2500), { once: true });
})();
