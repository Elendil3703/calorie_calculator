(function () {
  'use strict';

  // ====================================================================
  //  Supabase 配置 — 把下面两个值填好后 push 就启用
  //  Supabase 项目 → Project Settings → API
  //  这两个值可以公开（anon key 设计给前端用，权限由 RLS 控制）
  // ====================================================================
  const SUPABASE_URL = 'https://exirxesaxbqhfxddgocf.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV4aXJ4ZXNheGJxaGZ4ZGRnb2NmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkwMjAyMTIsImV4cCI6MjA5NDU5NjIxMn0.wCbbj_amBhkU9wFZkW2OKYhfsd6R3LZTd6XZ4NItV1E';
  // ====================================================================

  // ---------- Constants ----------
  const USERS = {
    cj:      { name: 'CJ',      region: '澳大利亚', email: 'juntaochen718@foxmail.com' },
    katrina: { name: 'Katrina', region: '中国',     email: '1huangkat@hdsb.ca' },
  };
  // 写死的身体数据 / 每日基础支出 / 计划运动量（默认值）。
  // CJ 的 BMR 1900 来自手表实测；Katrina 1358 由 Mifflin-St Jeor 公式算得。
  // 年龄由生日自动算（ageFrom）。
  const USER_PROFILES = {
    cj:      { gender: '男', birthday: '2003-07-18', height: 177, weight: 78.4, bmr: 1900, exercise: 800 },
    katrina: { gender: '女', birthday: '2000-11-16', height: 167, weight: 60, bmr: 1358, exercise: 350 },
  };
  const EMAIL_TO_USER = {};
  const EMAIL_TO_KEY = {};
  for (const k in USERS) { EMAIL_TO_USER[USERS[k].email] = USERS[k]; EMAIL_TO_KEY[USERS[k].email] = k; }
  const DEFAULT_DEFICIT = 500;
  // settings.threshold 列被复用为「热量缺口」；老数据通常是 1500+ 的摄入阈值，遇到就回退默认值。
  const MAX_PLAUSIBLE_DEFICIT = 1500;
  const MAX_PLAUSIBLE_EXERCISE = 3000;
  // 减 1kg 体重 ≈ 7700 大卡缺口（脂肪组织约 87% 纯脂肪 × 9 kcal/g）。
  // 民间常说的 7000 是四舍五入版，这里用文献值。
  const KCAL_PER_KG = 7700;
  // 体重输入的合理范围（kg），超出按无效处理。
  const MIN_PLAUSIBLE_WEIGHT = 20;
  const MAX_PLAUSIBLE_WEIGHT = 400;
  const KJ_TO_KCAL = 1 / 4.184;
  const LAST_LOGIN_KEY = 'calorie_calc_last_login_user';
  // 用户改运动量时，每按一下键都打一次库太浪费——攒 600ms 没新输入再写。
  const EXERCISE_SAVE_DEBOUNCE_MS = 600;
  const FRIDGE_BASIS_LABEL = { per_100g: '100g', per_serving: '份' };

  // ---------- State ----------
  let sb = null;
  let session = null;
  let userName = null;
  let userKey = null;
  let profile = null;
  let deficit = DEFAULT_DEFICIT;
  // 体重目标（settings.weight_current / weight_target）。null = 还没设置；
  // 当前体重没设置时横幅回退用 profile.weight。
  let weightCurrent = null;
  let weightTarget = null;
  // 体重锚点日期（'YYYY-MM-DD'）：缺口从这天起按每日已实现缺口自动扣减。
  // null = 没锚点，缺口只按静态体重差算。
  let weightSetDate = null;
  // 设置页里改了还没保存的卡片。为 true 时 renderSettings 不覆盖输入框。
  const settingsDraft = { deficit: false, weight: false };
  let editingEntryId = null;
  let dailyExercise = 0;
  let todayEntries = [];
  let historyData = {};
  // 过去 30 天每天吃过的东西：date → [{ name, calories }]。只给小猪做分析用，和 historyData 一起填。
  let historyFoods = {};
  // 过去 30 天的 daily_exercise 快照（没行 = 当天用 profile.exercise 默认值）。
  let historyExercise = {};
  // 过去 30 天的 daily_deficit 快照。没行 = 那一天没快照，
  // 统计页要按"无记录"处理——别拿当前 deficit 回填历史。
  let historyDeficit = {};
  // 放纵日集合（'YYYY-MM-DD'，含今天 + 过去 30 天）。在集合里 = 放纵日：
  // 统计图用特殊颜色标出，且当天摄入不计入统计。
  let cheatDays = new Set();
  // 当前打开的「往日详情」弹窗状态。date 为 null = 弹窗没开。
  let dayDetailDate = null;
  let dayDetailEntries = [];
  let statsRange = 'week';
  let inputMode = 'fridge';
  let midnightTimer = null;
  let currentDate = null;
  // 冰箱弹层新建时用哪种方式：'direct' 手填 / 'ai' AI 估算。本次打开期间记住上次选的。
  let fridgeMode = 'direct';
  let exerciseSaveTimer = null;
  // 防抖窗口里待写的运动量 {date, value}；记下编辑时的日期，别用切换后的 currentDate。
  let pendingExerciseSave = null;
  // dailyExercise 当前值对应的日期。daily_exercise 查询失败时靠它判断
  // 内存值是不是今天的：是就保留别动，不是（刚刷新/跨午夜）才回落默认。
  let exerciseLoadedDate = null;
  let fridgeItems = [];
  // 冰箱食物在历史记录里被吃过几次：name → { n, last }，loadAll 时从历史 entries 统计。
  // 今天的记录不在这里，排序时再从 todayEntries 实时加上。
  let fridgeUseHistory = {};
  // null = 添加模式；非 null = 正在编辑那一项 id
  let editingFridgeId = null;
  // 启动兜底定时器：12s 内 init 没走到稳定态就 hardReset。提到模块作用域，
  // 让 hardReset 能从任意路径里清掉它，不只是 DOMContentLoaded 内部。
  let initWatchdog = null;
  // afterAuth 已成功跑完的用户 id。SDK 在标签页重新聚焦 / 跨标签同步时会对
  // 同一个用户再补发一次 SIGNED_IN，这时不该再整套 afterAuth 跑一遍（两份
  // loadAll 并发、两次 renderAll，失败路径还会清 token + reload）。
  // 登出 / forceReauth 时清掉，这样换账号或重新登录仍会完整加载。
  let appReadyUserId = null;
  // 正在跑的 afterAuth：{ uid, run }（null = 没在跑），防同一用户并发两份。
  let afterAuthInFlight = null;
  let afterAuthRunSeq = 0;
  // 会话代次：每次登出 / forceReauth 加一。afterAuth 开跑时记下来，跑完发现
  // 变了就说明中途登出过——哪怕又用同一个账号登回来了，这一轮的结果也作废
  // （SIGNED_OUT 已把 profile/userName 清掉，只有新的 afterAuth 会重建它们）。
  let sessionEpoch = 0;

  function targetIntake() {
    if (!profile) return 0;
    return profile.bmr + dailyExercise - deficit;
  }
  // 每日运动量：以 daily_exercise 表为唯一真相。
  //   - 当天没行（返回 null）→ 用 profile.exercise 默认值（也就是次日"自动回默认"的来源）
  //   - 当天有行 → 用那个值（跨设备/浏览器一致）
  //   - 查询失败（返回 undefined）→ 和"没行"必须区分开：失败不代表该回默认，
  //     否则断网/超时时用户改过的值会被默认值冲掉显示。
  // 错误吞掉不抛，避免表还没建好时整个 loadAll 挂掉。
  async function fetchDailyExerciseFromDb(date) {
    if (!profile || !session) return undefined;
    try {
      const { data, error } = await withTimeout(
        sb.from('daily_exercise')
          .select('kcal')
          .eq('user_id', session.user.id)
          .eq('date', date)
          .maybeSingle(),
        6000,
        'fetchDailyExercise'
      );
      if (error) throw error;
      if (!data) return null;
      const v = Number(data.kcal);
      return (isFinite(v) && v >= 0 && v <= MAX_PLAUSIBLE_EXERCISE) ? v : null;
    } catch (e) {
      console.warn('[fetchDailyExercise] failed:', e);
      return undefined;
    }
  }
  // 返回是否写成功——flushPendingExerciseSave 靠它决定要不要保留待写值重试。
  async function saveDailyExerciseToDb(date, value) {
    if (!session) return false;
    try {
      const { error } = await withTimeout(
        sb.from('daily_exercise').upsert({
          user_id: session.user.id,
          date,
          kcal: value,
          updated_at: new Date().toISOString(),
        }),
        6000,
        'saveDailyExercise'
      );
      if (error) throw error;
      return true;
    } catch (e) {
      console.warn('[saveDailyExercise] failed:', e);
      if (isAuthError(e)) { await forceReauth('会话已过期，请重新登录'); }
      return false;
    }
  }
  async function clearDailyExerciseInDb(date) {
    if (!session) return;
    try {
      const { error } = await withTimeout(
        sb.from('daily_exercise').delete()
          .eq('user_id', session.user.id)
          .eq('date', date),
        6000,
        'clearDailyExercise'
      );
      if (error) throw error;
    } catch (e) {
      console.warn('[clearDailyExercise] failed:', e);
      if (isAuthError(e)) { await forceReauth('会话已过期，请重新登录'); }
    }
  }
  // 每日 deficit：和 daily_exercise 同模式，但语义不同——没行不能 fallback 到
  // settings.threshold，因为那只是"现在"的值。历史天没行就当作没快照、统计页跳过。
  async function saveDailyDeficitToDb(date, value) {
    if (!session) return;
    try {
      const { error } = await withTimeout(
        sb.from('daily_deficit').upsert({
          user_id: session.user.id,
          date,
          kcal: value,
          updated_at: new Date().toISOString(),
        }),
        6000,
        'saveDailyDeficit'
      );
      if (error) throw error;
    } catch (e) {
      console.warn('[saveDailyDeficit] failed:', e);
      if (isAuthError(e)) { await forceReauth('会话已过期，请重新登录'); }
    }
  }

  // 放纵日：有行 = 放纵日，没行 = 普通日。on=true upsert，on=false 删行。
  async function setCheatDayInDb(date, on) {
    if (!session) return;
    try {
      if (on) {
        const { error } = await withTimeout(
          sb.from('cheat_days').upsert({
            user_id: session.user.id,
            date,
            updated_at: new Date().toISOString(),
          }),
          6000,
          'setCheatDay'
        );
        if (error) throw error;
      } else {
        const { error } = await withTimeout(
          sb.from('cheat_days').delete()
            .eq('user_id', session.user.id)
            .eq('date', date),
          6000,
          'clearCheatDay'
        );
        if (error) throw error;
      }
    } catch (e) {
      console.warn('[setCheatDay] failed:', e);
      if (isAuthError(e)) { await forceReauth('会话已过期，请重新登录'); }
    }
  }

  // 待写运动量同步存 localStorage：hardReset/手动刷新会重载页面，内存里的
  // pending 会丢；存本地才能在重载 + 重新登录后由 loadAll 补写进库。
  // key 不带 sb- 前缀，hardReset/forceReauth 清会话时不会误删。
  const PENDING_EXERCISE_KEY = 'cc-pending-exercise';
  function persistPendingExerciseSave() {
    try {
      if (pendingExerciseSave) {
        localStorage.setItem(PENDING_EXERCISE_KEY, JSON.stringify(pendingExerciseSave));
      } else {
        localStorage.removeItem(PENDING_EXERCISE_KEY);
      }
    } catch (_) {}
  }
  function restorePendingExerciseSave() {
    if (pendingExerciseSave) return; // 内存里的更新，别被旧存档覆盖
    try {
      const raw = localStorage.getItem(PENDING_EXERCISE_KEY);
      if (!raw) return;
      const snap = JSON.parse(raw);
      const v = Number(snap && snap.value);
      const valid = snap &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(snap.date || '')) &&
        isFinite(v) && v >= 0 && v <= MAX_PLAUSIBLE_EXERCISE &&
        session && snap.userId === session.user.id;
      if (!valid) { localStorage.removeItem(PENDING_EXERCISE_KEY); return; }
      pendingExerciseSave = { date: snap.date, value: v, userId: snap.userId };
    } catch (_) {}
  }

  // 把还在防抖窗口里的待写值立刻冲到库里。失焦/关闭/切走/loadAll 前用。
  // 返回写库的 promise，调用方可以 await 它确保读回前已落库。
  // 只有写成功才清掉 pending：会话过期/断网时（含 forceReauth 把 session 清成
  // null 后 blur 再触发的那次 flush）值留在 pending 里，重新登录后 loadAll
  // 会再 flush 一次把这笔修改补写进库——否则用户的修改会静默丢失。
  function flushPendingExerciseSave() {
    if (exerciseSaveTimer) { clearTimeout(exerciseSaveTimer); exerciseSaveTimer = null; }
    const snap = pendingExerciseSave;
    if (!snap) return Promise.resolve();
    // 防串号：重登成了另一个账号时丢弃上一个账号的待写值。
    if (session && snap.userId && session.user.id !== snap.userId) {
      if (pendingExerciseSave === snap) { pendingExerciseSave = null; persistPendingExerciseSave(); }
      return Promise.resolve();
    }
    return saveDailyExerciseToDb(snap.date, snap.value).then((ok) => {
      // 期间用户又打了新值的话 pending 已被换成新快照，别误清。
      if (ok && pendingExerciseSave === snap) { pendingExerciseSave = null; persistPendingExerciseSave(); }
    });
  }

  // ---------- Utils ----------
  // 给可能 hang 住的 await 加超时兜底。
  // 历史问题：关闭窗口时 supabase 的 refresh-token rotation 可能写一半，
  // 重开后 getSession() 内部 refresh 会永远 await（fetch 卡在网络层），
  // UI 永远停在 login overlay。
  // 套个 timeout；超时按"网络/客户端卡住"处理（保留 token，reload 一次），不等于会话坏了。
  function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => {
        const e = new Error(`${label} 超时（${ms}ms）`);
        e.__timeout = true;
        rej(e);
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function daysAgoStr(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function formatDateLong(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    return `${y}年${m}月${d}日 周${weekdays[dt.getDay()]}`;
  }
  function formatDateShort(dateStr) {
    const [, m, d] = dateStr.split('-').map(Number);
    return `${m}/${d}`;
  }
  // 把 created_at（ISO timestamptz）格式化成本地 HH:MM，用于今日记录显示「添加时间」。
  // 老数据如果没有 created_at 或无法解析，返回空字符串。
  function formatTime(ts) {
    if (!ts) return '';
    const dt = new Date(ts);
    if (isNaN(dt.getTime())) return '';
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  }
  function round1(n) { return Math.round(n * 10) / 10; }
  // 库里 / 输入框里的体重值：合理范围内返回数值，否则 null（当"没设置"处理）。
  function plausibleWeight(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return (isFinite(n) && n >= MIN_PLAUSIBLE_WEIGHT && n <= MAX_PLAUSIBLE_WEIGHT) ? n : null;
  }
  function formatSignedKcal(v) {
    const r = round1(v);
    if (r === 0) return '0';
    return r > 0 ? `+${fmt(r)}` : `−${fmt(-r)}`;
  }
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return document.querySelectorAll(sel); }

  // ---------- 展示用小工具 ----------
  // 千分位 + 最多一位小数，只用于显示（输入框的值仍用 round1）。
  const NUM_FMT = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
  function fmt(n) { return NUM_FMT.format(round1(Number(n) || 0)); }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  // 「12月1日 周一」：比 formatDateLong 少了年份，列表和弹层标题用。
  function formatDateMid(dateStr, longWeekday) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const w = ['日', '一', '二', '三', '四', '五', '六'][dt.getDay()];
    return `${m}月${d}日 ${longWeekday ? '星期' : '周'}${w}`;
  }
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // index.html 顶部 <symbol id="i-xxx"> 图标集的引用。
  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }
  function iconHtml(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }
  // 底部浮动提示（共用 #lastEntryToast）。tone: '' | 'over' | 'error'。
  let toastTimer = null;
  function showToast(html, tone, ms) {
    const el = $('#lastEntryToast');
    if (!el) return;
    if (toastTimer) clearTimeout(toastTimer);
    el.className = 'toast' + (tone ? ' ' + tone : '');
    el.innerHTML = html;
    void el.offsetWidth; // 重新触发入场动画
    toastTimer = setTimeout(() => {
      el.classList.add('leaving');
      toastTimer = setTimeout(() => { el.classList.add('hidden'); toastTimer = null; }, 280);
    }, ms || 3200);
  }
  function toast(msg, tone) { showToast(escapeHtml(msg), tone || 'error', 2600); }

  // ---------- Auth ----------
  // 注意：不要给 createClient 传自定义 `lock`。supabase-js 2.107 起（本页固定用 2.118.0）默认就是
  // 无锁协调（refresh 单飞 + 提交守卫，不碰 navigator.locks）；一旦传了 lock，
  // 客户端会退回已废弃的 _acquireLock 排队路径：标签页重新聚焦时它持锁发
  // SIGNED_IN 并 await 所有回调，而我们的回调里 afterAuth→loadAll 的每个查询
  // 又要 getSession→排队等这把锁——互相等到 6 秒超时。实测切回前台后整整
  // 6 秒发不出任何请求（test_rig/refocus.js 可复现）。
  // 识别 Supabase 抛出的「会话失效」类错误。出现这些时必须强制重新登录，
  // 否则 localStorage 里的坏 token 会一直发给后端，所有请求都 401，
  // 用户只能开无痕窗口（参见之前那个「后端连不上」的 bug）。
  function isAuthError(e) {
    if (!e) return false;
    if (e.__timeout) return false; // 纯超时不是会话错误（别让 label 文字里的 session/token 误伤）
    const status = e.status || (e.context && e.context.status) || 0;
    if (status === 401 || status === 403) return true;
    // PostgrestError 没有 status 字段，401 的信息藏在 code/details 里：
    // 坏 token 时是 {code:"PGRST301", details:"None of the keys was able to
    // decode the JWT", message:"No suitable key or wrong key type"}——
    // 光看 message 认不出来，把 code 和 details 也拼进来一起匹配。
    const msg = [e.message, e.details, e.code, e.error_description]
      .filter(Boolean).join(' ').toLowerCase() || String(e).toLowerCase();
    return /pgrst30[12]|jwt|jws|token|refresh|session|not authenticated|user.*not.*found|expired|unauthor/i.test(msg);
  }
  // 重连/会话恢复失败时的终极兜底：清 sb-* + reload 一次。
  // 为什么不能光 forceReauth？supabase 客户端实例内部可能挂着卡死的
  // refresh promise（单飞的 refreshingDeferred），光清 localStorage 不掉，
  // 下一次 signInWithPassword 也会被它拖垮——用户只能手动
  // 刷新整个页面才好。这里替用户做了那次刷新。
  // sessionStorage 标志防循环：reload 后还触发就只 cleanup 不 reload，
  // 调用方落回 forceReauth/showLogin。成功 init 时 clearInitWatchdog
  // 会顺手把这个标志清掉，下次出错才能再 reload 一次。
  // 返回 true = 即将 reload；false = 这次不 reload，调用方自行兜底。
  // purgeTokens：只有确定 token 本身坏了（401 类真·会话失效 / 持久化 session 解析出错）
  // 才清 sb-*。纯超时 ≠ 会话坏：慢网 / 刚唤醒的电台 / 服务端冷路径都会超时，
  // 这时清掉还有效的 refresh token 只是把一次网络抖动放大成重输密码。reload 一次
  // 让客户端重建即可，登录态保留；reload 后再失败才由调用方落到 forceReauth。
  // （7 月那次"超时不清 token"出问题是因为当时 init 有死锁、会无限卡住；
  //   死锁已随自定义 lock 一起移除，且 SIGNED_IN 已有 initSettled 门闸。）
  function hardReset(reason, purgeTokens) {
    console.warn('[hardReset]', reason, purgeTokens ? '(purging tokens)' : '(keeping tokens)');
    if (initWatchdog) { clearTimeout(initWatchdog); initWatchdog = null; }
    if (purgeTokens) {
      try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('sb-')) keys.push(k);
        }
        for (const k of keys) localStorage.removeItem(k);
      } catch (_) {}
    }
    if (!sessionStorage.getItem('cc_emergency_reset')) {
      sessionStorage.setItem('cc_emergency_reset', '1');
      location.reload();
      return true;
    }
    return false;
  }
  async function forceReauth(msg) {
    console.warn('[forceReauth]', msg);
    // signOut 自己也要打网络（还可能先触发一次 refresh），坏 token / 断网下同样会 hang，
    // 没超时的话 forceReauth 永远不返回，UI 永远卡在 loading——
    // 这就是上一版 timeout 兜底为什么没生效。这里 2 秒强制放行。
    try {
      await withTimeout(sb.auth.signOut({ scope: 'local' }), 2000, 'forceReauth/signOut');
    } catch (e) {
      console.warn('[forceReauth] signOut skipped:', e.message || e);
    }
    // 兜底：signOut 自己也可能因坏 token 出错或刚刚被超时跳过，直接铲掉所有 sb-* 键。
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('sb-')) keys.push(k);
      }
      for (const k of keys) localStorage.removeItem(k);
    } catch (_) {}
    session = null;
    sessionEpoch++;
    appReadyUserId = null;
    afterAuthInFlight = null; // 之后同一账号再登录要重新走完整 afterAuth
    userName = null;
    userKey = null;
    profile = null;
    deficit = DEFAULT_DEFICIT;
    weightCurrent = null;
    weightTarget = null;
    weightSetDate = null;
    if (midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null; }
    showLogin(msg || '会话已过期，请重新登录');
  }
  // ---------- 首屏快照（stale-while-revalidate） ----------
  // 每次数据加载/变更后把界面状态存一份到 localStorage；冷启动时如果本地还有
  // 该用户的 token、且快照是今天的，就先用快照把界面画出来、藏掉遮罩，再在
  // 后台走正常的 getSession → loadAll 刷新。这样打开 app 不用盯着「正在恢复会话」
  // 转圈等 refresh + 查询那一两秒；真正的会话确认失败时照常回到登录页。
  // key 不带 sb- 前缀，hardReset/forceReauth 清会话时不会误删（showLogin 会清）。
  const SNAPSHOT_KEY = 'cc-snapshot';
  const SNAPSHOT_VERSION = 1;
  function authStorageKey() {
    try { return 'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token'; } catch (_) { return null; }
  }
  // 从邮箱推出用户名/档案（afterAuth 和快照恢复共用）。
  function setUserFromEmail(email) {
    userKey = EMAIL_TO_KEY[email] || null;
    const u = EMAIL_TO_USER[email];
    userName = u ? u.name : String(email || '').split('@')[0];
    profile = userKey ? USER_PROFILES[userKey] : null;
  }
  // 周岁：今年生日还没到就少算一岁。
  function ageFrom(bday, today) {
    const age = Number(today.slice(0, 4)) - Number(bday.slice(0, 4));
    return today.slice(5) < bday.slice(5) ? age - 1 : age;
  }
  function persistSnapshot() {
    // 只在会话确认过、且这个用户的 loadAll 已经成功跑完后才存——否则换账号后
    // 新用户刚登录、旧用户的数据还在内存里时（切后台触发的保存）会把 A 的记录
    // 存到 B 名下；快照模式下（session 还没回来）也不会覆盖。
    if (!session || !session.user || !currentDate || !profile) return;
    if (appReadyUserId !== session.user.id) return;
    try {
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
        v: SNAPSHOT_VERSION,
        userId: session.user.id,
        email: session.user.email,
        date: currentDate,
        savedAt: Date.now(),
        dailyExercise, deficit, weightCurrent, weightTarget, weightSetDate,
        todayEntries, historyData, historyExercise, historyDeficit,
        cheatDays: Array.from(cheatDays),
        fridgeItems,
      }));
    } catch (_) {}
  }
  // 返回可用的快照，否则 null。要求：格式对、是今天的、本地还有同一用户的 token。
  function readSnapshot() {
    try {
      const raw = localStorage.getItem(SNAPSHOT_KEY);
      if (!raw) return null;
      const snap = JSON.parse(raw);
      if (!snap || snap.v !== SNAPSHOT_VERSION || snap.date !== todayStr() || !snap.userId || !snap.email) return null;
      const key = authStorageKey();
      const tokRaw = key ? localStorage.getItem(key) : null;
      if (!tokRaw) return null;
      const tok = JSON.parse(tokRaw);
      if (!tok || !tok.user || tok.user.id !== snap.userId) return null;
      if (!EMAIL_TO_KEY[snap.email]) return null;
      return snap;
    } catch (_) { return null; }
  }
  function applySnapshot(snap) {
    setUserFromEmail(snap.email);
    currentDate = snap.date;
    dailyExercise = Number(snap.dailyExercise) || 0;
    exerciseLoadedDate = snap.date;
    const snapDeficit = Number(snap.deficit);
    deficit = (isFinite(snapDeficit) && snapDeficit >= 0 && snapDeficit <= MAX_PLAUSIBLE_DEFICIT) ? snapDeficit : DEFAULT_DEFICIT;
    weightCurrent = plausibleWeight(snap.weightCurrent);
    weightTarget = plausibleWeight(snap.weightTarget);
    weightSetDate = snap.weightSetDate || null;
    todayEntries = Array.isArray(snap.todayEntries) ? snap.todayEntries : [];
    historyData = snap.historyData || {};
    historyExercise = snap.historyExercise || {};
    historyDeficit = snap.historyDeficit || {};
    cheatDays = new Set(Array.isArray(snap.cheatDays) ? snap.cheatDays : []);
    fridgeItems = Array.isArray(snap.fridgeItems) ? snap.fridgeItems : [];
  }
  function clearSnapshot() { try { localStorage.removeItem(SNAPSHOT_KEY); } catch (_) {} }
  // 快照先画出来、会话还没确认的那不到一秒里（或会话已失效时），写操作要先等一等。
  // 闸门覆盖整个恢复过程（afterAuth 的 loadAll 还在跑时也算），否则这时写入的记录
  // 会被随后到达的 loadAll 结果从界面上盖掉，用户以为没加上又加一遍。
  function sessionReady() {
    return !!session && !(afterAuthInFlight && afterAuthInFlight.uid === session.user.id);
  }
  // 小猪按钮跟着同一道闸门走：还不能用时显示转圈、点不了。session / afterAuthInFlight 变了就调。
  function syncVoiceFab() {
    const btn = $('#voiceOpenBtn');
    const ready = sessionReady();
    btn.disabled = !ready;
    btn.setAttribute('aria-label', ready ? '菠萝小猪' : '菠萝小猪，正在加载');
  }
  function requireSession() {
    if (sessionReady()) return true;
    alert('正在恢复会话，请稍候一两秒再试');
    return false;
  }

  // ---------- 后台同步小标 ----------
  // 切回前台 / 跨午夜的 loadAll 在后台跑，以前界面上没有任何提示，慢网下看着
  // 像死了、点了又没反应。这里只做一个不挡操作的小标（页头标题旁）：开始显示
  // 「同步中…」，结束隐藏，非会话类失败时短暂显示「同步失败」。
  // 用计数而不是布尔：两次刷新重叠时不会被先结束的那次提前藏掉。
  // 再加一个代次：登出 / 会话失效（syncReset）时 +1，登出之前发起、之后才
  // 结束的"孤儿"刷新拿着旧代次来 syncEnd 会被直接忽略——否则它会在登录页
  // 或刚登回来的页面上冒出「同步失败」，或把新会话正在进行的刷新计数减掉。
  let syncDepth = 0;
  let syncFailTimer = null;
  let syncGen = 0;
  function setSyncBadge(text, cls) {
    const el = document.getElementById('syncBadge');
    if (!el) return;
    el.classList.remove('syncing', 'error');
    if (!text) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = text;
    if (cls) el.classList.add(cls);
    el.classList.remove('hidden');
  }
  // 返回当前代次，调用方原样传回 syncEnd。
  function syncBegin() {
    if (syncFailTimer) { clearTimeout(syncFailTimer); syncFailTimer = null; }
    syncDepth++;
    setSyncBadge('同步中…', 'syncing');
    return syncGen;
  }
  function syncEnd(gen, failed) {
    if (gen !== syncGen) return; // 登出前发起的孤儿刷新，小标已被 syncReset 清掉，别再碰
    if (syncDepth > 0) syncDepth--;
    if (syncDepth > 0) return;
    if (failed) {
      setSyncBadge('同步失败', 'error');
      syncFailTimer = setTimeout(() => {
        syncFailTimer = null;
        if (syncDepth === 0) setSyncBadge(null);
      }, 4000);
    } else {
      setSyncBadge(null);
    }
  }
  // 登出 / 会话失效后小标没意义了：showLogin 里调用，连计数一起清零。
  function syncReset() {
    syncGen++;
    syncDepth = 0;
    if (syncFailTimer) { clearTimeout(syncFailTimer); syncFailTimer = null; }
    setSyncBadge(null);
  }
  // init 期间盖在最上层的"请稍后"遮罩。HTML 默认显示，凡是走到稳定态
  // (showLogin / hideLogin / 早期错误 return) 都要把它藏掉，否则用户
  // 一直看到「正在恢复会话」转圈圈。
  function hideInitOverlay() {
    const el = document.getElementById('initOverlay');
    if (el) el.classList.add('hidden');
  }
  function showLogin(msg) {
    hideInitOverlay();
    syncReset();
    syncVoiceFab();
    // 没保存的修改和开着的编辑弹层属于上一个账号，别带到下一次登录。
    settingsDraft.deficit = settingsDraft.weight = false;
    paintSettingsDraft();
    closeEntryEdit();
    clearSnapshot(); // 回到登录页 = 这台设备上的会话不再可信，别再用旧快照抢先画
    $('#loginOverlay').classList.remove('hidden');
    $('#loginError').textContent = msg || '';
    const last = localStorage.getItem(LAST_LOGIN_KEY);
    if (last && USERS[last]) $('#loginUser').value = last;
    syncLoginSeg();
    // init 期间按钮默认是 disabled 的「正在恢复会话…」（见 DOMContentLoaded）。
    // showLogin 说明该让用户登录了，把按钮放回可点。
    // 但要避开 handleLogin 进行中的「登录中…」——那是真正在登的状态，
    // 不能被异步事件（如 SIGNED_OUT 巧合触发 showLogin）覆盖回「登录」。
    const btn = $('#loginBtn');
    if (btn.textContent !== '登录中…') {
      btn.disabled = false;
      btn.textContent = '登录';
    }
    $('#loginPassword').focus();
  }
  // 登录页的用户分段控件只是 #loginUser 这个 <select> 的外观，值始终以 select 为准。
  function syncLoginSeg() {
    const v = $('#loginUser').value;
    const btns = $$('#loginSeg .seg');
    btns.forEach((b, i) => {
      const on = b.dataset.user === v;
      b.classList.toggle('active', on);
      if (on) $('#loginSeg').style.setProperty('--i', i);
    });
  }
  function hideLogin() {
    hideInitOverlay();
    $('#loginOverlay').classList.add('hidden');
    $('#loginPassword').value = '';
  }
  async function handleLogin() {
    // init 期间按钮处于「正在恢复会话…」disabled。表单 submit 还可能
    // 从 Enter 键绕过 disabled，这里再保险一次：disabled 就不要往下走。
    // 也顺手挡住 handleLogin 自身的重入（已经 disabled=true + 登录中…）。
    if ($('#loginBtn').disabled) return;
    const key = $('#loginUser').value;
    const password = $('#loginPassword').value;
    const user = USERS[key];
    if (!user) return;
    if (!password) { $('#loginError').textContent = '请输入密码'; return; }
    $('#loginError').textContent = '';
    const btn = $('#loginBtn');
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      // 套超时，否则网络卡死时按钮永远停在"登录中…"。
      const { error } = await withTimeout(
        sb.auth.signInWithPassword({ email: user.email, password }),
        10000,
        'signInWithPassword'
      );
      if (error) throw error;
      localStorage.setItem(LAST_LOGIN_KEY, key);
    } catch (e) {
      if (e.__timeout) {
        // 登录请求卡住 = 网络慢/断。注意 SDK 要等 SIGNED_IN 回调（afterAuth 的整套
        // loadAll）跑完才 resolve，所以这 10 秒其实包住了登录 + 首屏加载：很可能
        // 登录早成功、只是加载慢。之前这里清 sb-* 会把刚拿到的会话删掉——不再清。
        console.warn('[handleLogin] timeout — keeping tokens, prompting retry');
        $('#loginError').textContent = '登录请求超时，请检查网络后再试一次';
      } else {
        $('#loginError').textContent = '登录失败：' + (e.message || '未知错误');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '登录';
    }
  }
  async function handleLogout() {
    if (!confirm('确定登出？')) return;
    await sb.auth.signOut();
  }

  // ---------- Data ----------
  // 加载首屏/刷新需要的全部数据。查询分两波并行发出（之前 8 个串行往返，
  // 慢网下光这一段就要 1–2 秒）：
  //   第一波：今日运动量 ∥ settings ∥ 今日 entries
  //   第二波：（要先拿到 settings 的体重锚点日期才知道历史窗口）
  //           历史 entries ∥ 历史运动量 ∥ 历史 deficit ∥ 放纵日 ∥ 冰箱
  // 错误语义与串行版完全一致：settings / 今日 entries / 历史 entries 失败整体抛出，
  // 其余几张表失败吞掉走默认值。
  // 结果先放局部变量，最后确认会话还是开跑时那一个（没登出、没换账号）才一次性
  // 写进全局并 upsert deficit 快照——否则中途登出/换账号时，过期的这一轮会把
  // 旧账号的数据和 deficit 写到新账号名下。
  async function loadAll() {
    // 先把还在防抖窗口里的运动量写库，否则下面 fetch 会读回旧值/默认值，
    // 把用户刚改还没落库的数字冲掉（切回前台 / 跨午夜刷新时最容易触发）。
    restorePendingExerciseSave();
    await flushPendingExerciseSave();
    currentDate = todayStr();
    const today = currentDate;
    const userId = session.user.id;
    const epoch = sessionEpoch;
    const q = (builder, label) => withTimeout(builder, 8000, label);
    // 硬依赖：出错就抛，整个 loadAll 失败。
    const required = (promise) => promise.then((r) => { if (r.error) throw r.error; return r.data; });
    // 可选表（可能还没建好 / 偶发失败）：出错吞掉，返回 null 让调用处走默认值。
    const optional = (promise, label) => required(promise).catch((e) => {
      console.warn(`[loadAll] ${label} failed:`, e);
      return null;
    });

    // ---- 第一波 ----
    const [exFromDb, settings, entries] = await Promise.all([
      fetchDailyExerciseFromDb(today), // 自带 try/catch：null=没行，undefined=查询失败
      required(q(
        sb.from('settings').select('threshold, weight_current, weight_target, weight_set_date').eq('user_id', userId).maybeSingle(),
        'loadAll/settings'
      )),
      required(q(
        sb.from('entries').select('*').eq('date', today).order('created_at', { ascending: false }),
        'loadAll/entries'
      )),
    ]);
    const stored = settings != null ? Number(settings.threshold) : null;
    const nextDeficit = (stored != null && isFinite(stored) && stored >= 0 && stored <= MAX_PLAUSIBLE_DEFICIT)
      ? stored
      : DEFAULT_DEFICIT;
    const nextWeightCurrent = settings ? plausibleWeight(settings.weight_current) : null;
    const nextWeightTarget = settings ? plausibleWeight(settings.weight_target) : null;
    const nextWeightSetDate = (settings && /^\d{4}-\d{2}-\d{2}$/.test(String(settings.weight_set_date || '')))
      ? String(settings.weight_set_date)
      : null;

    // 今日运动量在第一波结束就写进全局，不等第二波：用户可能在第二波的几秒里
    // 改了运动量并已保存成功（pending 已清），拖到最后再赋值会用第一波读到的
    // 旧值把它盖回去。这里只动 dailyExercise 一个值，同样先确认会话没变。
    // 优先级：今天的待写值（上面 flush 失败时还留着，是用户最新的修改）
    //   > 库里读到的结果（null = 没行，回默认）
    //   > 查询失败：内存值是今天的就保留，否则（刚刷新/跨午夜）只能回默认。
    if (sessionEpoch === epoch && session && session.user.id === userId) {
      const pendingToday = (pendingExerciseSave &&
          pendingExerciseSave.date === today &&
          (!pendingExerciseSave.userId || pendingExerciseSave.userId === userId))
        ? pendingExerciseSave.value : null;
      if (pendingToday != null) {
        dailyExercise = pendingToday;
      } else if (exFromDb !== undefined) {
        dailyExercise = exFromDb != null ? exFromDb : (profile ? profile.exercise : 0);
      } else if (exerciseLoadedDate !== today) {
        dailyExercise = profile ? profile.exercise : 0;
      }
      exerciseLoadedDate = today;
    }

    // 历史窗口默认 30 天；体重锚点更早的话往前扩到锚点日，
    // 否则累计缺口会漏掉窗口外的天数（YYYY-MM-DD 字符串可直接比大小）。
    let startStr = daysAgoStr(30);
    if (nextWeightSetDate && nextWeightSetDate < startStr) startStr = nextWeightSetDate;

    // ---- 第二波 ----
    const [hist, hex, hdf, hcd, fridge] = await Promise.all([
      required(q(
        // name/detail 用来统计冰箱食物的使用次数（首页胶囊按常用排序），不多发请求。
        sb.from('entries').select('date, calories, name, detail').gte('date', startStr).lt('date', today),
        'loadAll/history'
      )),
      // 历史 daily_exercise / daily_deficit 快照、放纵日：表可能还没建好（新 schema），
      // 错误吞掉走默认值，整体 loadAll 不挂。
      optional(q(
        sb.from('daily_exercise').select('date, kcal').gte('date', startStr).lt('date', today),
        'loadAll/historyExercise'
      ), 'historyExercise'),
      optional(q(
        sb.from('daily_deficit').select('date, kcal').gte('date', startStr).lte('date', today),
        'loadAll/historyDeficit'
      ), 'historyDeficit'),
      // 放纵日集合：含今天（统计页不画今天，但今日页的按钮要回显状态）。
      optional(q(
        sb.from('cheat_days').select('date').gte('date', startStr).lte('date', today),
        'loadAll/cheatDays'
      ), 'cheatDays'),
      // fridge_items 表如果还没在 Supabase 里建好，PostgREST 会回 PGRST205/42P01。
      // 那时整个 loadAll 不应该挂掉——其余功能（今日/统计）都能继续用。
      optional(q(
        sb.from('fridge_items').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
        'loadAll/fridge'
      ), 'fridge'),
    ]);

    // ---- 会话还是开跑时那一个？不是就整轮作废，什么都不写 ----
    if (sessionEpoch !== epoch || !session || session.user.id !== userId) {
      console.warn('[loadAll] session changed during load; discarding results');
      return;
    }

    // ---- 一次性写进全局 ----
    deficit = nextDeficit;
    weightCurrent = nextWeightCurrent;
    weightTarget = nextWeightTarget;
    weightSetDate = nextWeightSetDate;
    todayEntries = entries || [];

    historyData = {};
    historyFoods = {};
    fridgeUseHistory = {};
    for (const row of (hist || [])) {
      historyData[row.date] = (historyData[row.date] || 0) + Number(row.calories);
      (historyFoods[row.date] = historyFoods[row.date] || []).push({ name: row.name, calories: Number(row.calories) });
      countFridgeUse(fridgeUseHistory, row);
    }
    historyExercise = {};
    for (const row of (hex || [])) historyExercise[row.date] = Number(row.kcal);
    historyDeficit = {};
    for (const row of (hdf || [])) historyDeficit[row.date] = Number(row.kcal);
    cheatDays = new Set();
    for (const row of (hcd || [])) cheatDays.add(row.date);
    fridgeItems = fridge || [];

    // 给今天 upsert 一个 deficit 快照，覆盖最新设定。改 deficit 也会走 saveDeficit 再写一次。
    if (historyDeficit[today] !== deficit) {
      historyDeficit[today] = deficit;
      saveDailyDeficitToDb(today, deficit);
    }
  }

  async function addEntry(payload) {
    if (!requireSession()) return null;
    payload.date = todayStr();
    payload.user_id = session.user.id;
    const { data, error } = await sb.from('entries').insert(payload).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('添加失败：' + error.message);
      return null;
    }
    if (data.date === currentDate) todayEntries.unshift(data);
    return data;
  }
  // AI 多项一次性写入。一次 insert 走一次 PostgREST，比循环 addEntry 省 N-1 次 RTT。
  // 顺手把 AI 返回的顺序也保留——倒着 unshift，让 payloads[0] 落在 todayEntries 最前。
  async function addEntries(payloads) {
    if (!requireSession()) return null;
    if (!payloads || payloads.length === 0) return [];
    const today = todayStr();
    const userId = session.user.id;
    const enriched = payloads.map(p => ({ ...p, date: today, user_id: userId }));
    const { data, error } = await sb.from('entries').insert(enriched).select();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('添加失败：' + error.message);
      return null;
    }
    for (let i = data.length - 1; i >= 0; i--) {
      if (data[i].date === currentDate) todayEntries.unshift(data[i]);
    }
    return data;
  }
  async function removeEntry(id) {
    if (!requireSession()) return;
    const removed = todayEntries.find(e => e.id === id) || null;
    const { error } = await sb.from('entries').delete().eq('id', id);
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return; }
      alert('删除失败：' + error.message);
      return;
    }
    todayEntries = todayEntries.filter(e => e.id !== id);
    renderToday();
    // 这条记录来自开启了容量追踪的冰箱条目：把进度退回去（最低到 0——
    // 如果这瓶在添加后已经归零换新，退到 0 就好，不往上一瓶倒推）。
    if (removed && removed.fridge_item_id && Number(removed.amount_ml) > 0) {
      const item = fridgeItems.find(it => it.id === removed.fridge_item_id);
      const vol = volumeInfo(item);
      if (vol) {
        const newUsed = round1(Math.max(0, vol.used - Number(removed.amount_ml)));
        const updated = await updateFridgeItem(item.id, { volume_used_ml: newUsed });
        if (updated) renderFridge();
      }
    }
  }
  // ---- 往日详情弹窗用的 entries 读写。和今日的 addEntry/removeEntry 分开，
  //      因为这些操作针对任意一天，要顺手保持 todayEntries 同步（万一改的是今天）。
  async function fetchEntriesForDate(date) {
    const { data, error } = await withTimeout(
      sb.from('entries').select('*').eq('date', date).order('created_at', { ascending: false }),
      8000,
      'fetchEntriesForDate'
    );
    if (error) throw error;
    return data || [];
  }
  async function updateEntryCalories(id, calories) {
    const { data, error } = await sb.from('entries')
      .update({ calories }).eq('id', id).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('保存失败：' + error.message);
      return null;
    }
    const idx = todayEntries.findIndex(e => e.id === id);
    if (idx >= 0) todayEntries[idx] = data;
    return data;
  }
  // 小猪用：一次改名字和 / 或热量。patch 里有什么改什么。
  async function updateEntryFields(id, patch) {
    if (!requireSession()) return null;
    const { data, error } = await sb.from('entries')
      .update(patch).eq('id', id).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('保存失败：' + error.message);
      return null;
    }
    const idx = todayEntries.findIndex(e => e.id === id);
    if (idx >= 0) todayEntries[idx] = data;
    return data;
  }
  async function deleteEntryById(id) {
    if (!requireSession()) return false;
    const { error } = await sb.from('entries').delete().eq('id', id);
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return false; }
      alert('删除失败：' + error.message);
      return false;
    }
    todayEntries = todayEntries.filter(e => e.id !== id);
    return true;
  }
  async function insertEntryForDate(date, payload) {
    if (!requireSession()) return null;
    const enriched = { ...payload, date, user_id: session.user.id };
    const { data, error } = await sb.from('entries').insert(enriched).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('添加失败：' + error.message);
      return null;
    }
    if (date === currentDate) todayEntries.unshift(data);
    return data;
  }

  async function saveDeficit(value) {
    if (!requireSession()) return false;
    const { error } = await sb.from('settings').upsert({
      user_id: session.user.id,
      threshold: value,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return false; }
      alert('保存失败：' + error.message);
      return false;
    }
    deficit = value;
    // 同步写一份当天的 daily_deficit 快照，让统计页今天起对得上。
    historyDeficit[currentDate] = value;
    saveDailyDeficitToDb(currentDate, value);
    return true;
  }

  // 体重目标：和 deficit 存同一行 settings。threshold 一并带上，
  // 免得首次 upsert（行还不存在）时落成列默认值 2000。
  // 锚点日期：当前体重变了（或从没设过锚点）就从今天重新起算累计缺口；
  // 只改目标体重不动锚点，已积累的进度保留。
  async function saveWeights(current, target) {
    if (!requireSession()) return false;
    const setDate = (weightCurrent == null || current !== weightCurrent || !weightSetDate)
      ? todayStr()
      : weightSetDate;
    const { error } = await sb.from('settings').upsert({
      user_id: session.user.id,
      threshold: deficit,
      weight_current: current,
      weight_target: target,
      weight_set_date: setDate,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return false; }
      alert('保存失败：' + error.message);
      return false;
    }
    weightCurrent = current;
    weightTarget = target;
    weightSetDate = setDate;
    return true;
  }

  // ---------- Fridge ----------
  async function addFridgeItem(payload) {
    if (!requireSession()) return null;
    payload.user_id = session.user.id;
    const { data, error } = await sb.from('fridge_items').insert(payload).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('添加失败：' + error.message);
      return null;
    }
    fridgeItems.unshift(data);
    return data;
  }
  async function updateFridgeItem(id, patch) {
    patch.updated_at = new Date().toISOString();
    const { data, error } = await sb.from('fridge_items')
      .update(patch).eq('id', id).select().single();
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return null; }
      alert('保存失败：' + error.message);
      return null;
    }
    const idx = fridgeItems.findIndex(it => it.id === id);
    if (idx >= 0) fridgeItems[idx] = data;
    return data;
  }
  async function removeFridgeItem(id) {
    if (!requireSession()) return false;
    const { error } = await sb.from('fridge_items').delete().eq('id', id);
    if (error) {
      if (isAuthError(error)) { await forceReauth('会话已过期，请重新登录'); return; }
      alert('删除失败：' + error.message);
      return;
    }
    fridgeItems = fridgeItems.filter(it => it.id !== id);
  }

  // ---------- Midnight rollover ----------
  function scheduleMidnight() {
    if (midnightTimer) clearTimeout(midnightTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    midnightTimer = setTimeout(async () => {
      midnightTimer = null;
      // 已登出就什么都不做、也不再挂下一次——下次登录的 afterAuth 会重新安排。
      // 否则刷新途中登出时，这个孤儿回调会把定时器续到下个午夜，在登录页上闪「同步失败」。
      if (!session) return;
      const gen = syncBegin();
      try { await loadAll(); renderAll(); syncEnd(gen, false); } catch (e) { console.warn(e); syncEnd(gen, true); }
      if (session) scheduleMidnight();
    }, next - now);
  }

  // ---------- Rendering ----------
  function entriesTotal(entries) {
    return entries.reduce((s, e) => s + Number(e.calories), 0);
  }
  function renderAll() {
    renderHeader();
    renderToday();
    renderFridge();
    renderStats();
    renderSettings();
  }
  function renderHeader() {
    $('#currentUserBadge').textContent = userName || '--';
    const email = session && session.user ? session.user.email : '';
    $('#settingsUserName').innerHTML = userName
      ? `<span class="account-name">${escapeHtml(userName)}</span><span class="account-email">${escapeHtml(email)}</span>`
      : '--';
  }
  function updateCheatButton() {
    const btn = $('#cheatToggleBtn');
    if (!btn) return;
    const on = cheatDays.has(currentDate || todayStr());
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  async function handleToggleCheat() {
    if (!requireSession()) return;
    const date = currentDate || todayStr();
    const on = !cheatDays.has(date);
    if (on) cheatDays.add(date); else cheatDays.delete(date);
    updateCheatButton();
    await setCheatDayInDb(date, on);
    renderStats();
  }
  // 自锚点日起、到昨天为止已实现的累计缺口（今天还没过完不计）。
  // 盈余日按负数往回加；放纵日和没记录的日子不计（0 贡献）。
  // 数据来源和统计页同一套：historyData / historyExercise / cheatDays，
  // loadAll 的抓取窗口已保证覆盖到锚点日。
  function cumulativeDeficitSince(anchorDate) {
    if (!profile) return 0;
    const bmr = profile.bmr;
    const defaultExercise = profile.exercise || 0;
    const today = todayStr();
    let sum = 0;
    const [y, m, d] = anchorDate.split('-').map(Number);
    const cur = new Date(y, m - 1, d);
    for (let guard = 0; guard < 1000; guard++) {
      const ds = `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}-${String(cur.getDate()).padStart(2,'0')}`;
      if (ds >= today) break;
      if (!cheatDays.has(ds)) {
        const total = historyData[ds] || 0;
        if (total > 0) {
          const ex = historyExercise[ds] != null ? historyExercise[ds] : defaultExercise;
          sum += (bmr + ex) - total;
        }
      }
      cur.setDate(cur.getDate() + 1);
    }
    return sum;
  }
  // 距目标体重横幅：还需缺口 = (锚点体重 − 目标体重) × KCAL_PER_KG − 累计已实现缺口。
  // 当前体重没在设置里填过就回退到 profile 里的静态体重（此时没锚点、不扣减）；
  // 目标体重没设置就提示去设置页填。
  function renderGoalBanner() {
    const el = $('#goalBanner');
    if (!el) return;
    const anchorWeight = weightCurrent != null ? weightCurrent : (profile ? profile.weight : null);
    el.classList.remove('empty', 'done');
    if (anchorWeight == null || weightTarget == null) {
      // 没设目标：整张卡是个入口，点了去设置页（事件在 setupEvents 里）。
      el.classList.add('empty');
      el.innerHTML = `${iconHtml('target')}<span>设定目标体重</span><svg class="icon chev" aria-hidden="true"><use href="#i-chevron"/></svg>`;
    } else {
      const totalKcal = (anchorWeight - weightTarget) * KCAL_PER_KG;
      const cum = weightSetDate ? cumulativeDeficitSince(weightSetDate) : 0;
      const gapKcal = totalKcal - cum;
      if (gapKcal <= 0) {
        el.classList.add('done');
        el.innerHTML = `<div class="goal-head">${iconHtml('target')}<span>已达到目标体重 ${round1(weightTarget)} kg</span></div>`;
      } else {
        const gapKg = Math.round(gapKcal / KCAL_PER_KG * 100) / 100;
        const daysLeft = deficit > 0 ? Math.ceil(gapKcal / deficit) : 0;
        // 进度条：从锚点体重到目标体重这段路，已累计的缺口走了多少。
        const pct = totalKcal > 0 ? Math.max(0, Math.min(100, cum / totalKcal * 100)) : 0;
        el.innerHTML =
          `<div class="goal-head">${iconHtml('target')}<span>目标 ${round1(weightTarget)} kg</span>`
          + (daysLeft > 0 ? `<span class="goal-days">约 ${daysLeft} 天</span>` : '') + `</div>`
          + `<div class="goal-main"><span class="num">${gapKg}</span><span class="unit">kg</span>`
          + `<span class="goal-sub">还差 ${fmt(Math.round(gapKcal))} 大卡</span></div>`
          + `<div class="goal-track"><i style="width:${pct.toFixed(1)}%"></i></div>`
          + `<div class="goal-ends"><span${weightSetDate ? ` title="${formatDateShort(weightSetDate)} 起"` : ''}>${round1(anchorWeight)} kg</span><span>${round1(weightTarget)} kg</span></div>`;
      }
    }
    el.classList.remove('hidden');
  }
  function renderToday() {
    persistSnapshot(); // 每次记录/运动量/设置变动后都会走到这里，顺手把快照更新掉
    scheduleVoiceGreetPrefetch(); // 语音弹层的开场白跟着今天的记录变，后台先要好
    renderGoalBanner();
    $('#dateLine').textContent = formatDateMid(currentDate || todayStr(), true);
    updateCheatButton();
    const target = targetIntake();
    const total = entriesTotal(todayEntries);
    paintSummary(total, target);

    if (profile) {
      $('#bdBmr').textContent = fmt(profile.bmr);
      const exInput = $('#bdExerciseInput');
      if (document.activeElement !== exInput) exInput.value = round1(dailyExercise);
      $('#bdDeficit').textContent = fmt(deficit);
      $('#bdTarget').textContent = fmt(target);
    }

    const list = $('#entryList');
    list.innerHTML = '';
    if (todayEntries.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '还没有记录';
      list.appendChild(li);
      return;
    }
    for (const e of todayEntries) {
      const li = document.createElement('li');
      const kind = entryKind(e);
      const lead = document.createElement('span');
      lead.className = 'lead ' + kind;
      lead.appendChild(icon(ENTRY_ICONS[kind]));
      const left = document.createElement('div');
      left.className = 'entry-main';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = e.name;
      left.appendChild(name);
      const d = entryDetail(e);
      if (d) {
        const detail = document.createElement('div');
        detail.className = 'detail';
        detail.textContent = d;
        left.appendChild(detail);
      }

      // 右侧两行：热量在上，添加时间在下。
      const kcal = document.createElement('div');
      kcal.className = 'entry-side';
      const time = formatTime(e.created_at);
      kcal.innerHTML = `<span class="kcal">${fmt(e.calories)}<small>大卡</small></span>`
        + (time ? `<span class="time">${time}</span>` : '');
      const del = document.createElement('button');
      del.className = 'delete';
      del.title = '删除';
      del.setAttribute('aria-label', `删除 ${e.name}`);
      del.appendChild(icon('xmark'));
      del.addEventListener('click', () => removeEntry(e.id));

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'entry-edit';
      edit.setAttribute('aria-label', `编辑 ${e.name}，${fmt(e.calories)} 大卡`);
      edit.append(lead, left, kcal);
      edit.addEventListener('click', () => openEntryEdit(e));
      li.appendChild(edit);
      li.appendChild(del);
      list.appendChild(li);
    }
  }
  // ---------- 编辑今日记录 ----------
  function openEntryEdit(entry) {
    editingEntryId = entry.id;
    $('#e_name').value = entry.name;
    $('#e_kcal').value = round1(entry.calories);
    syncEntrySaveBtn();
    openSheet('#entrySheet');
  }
  function closeEntryEdit() {
    editingEntryId = null;
    closeSheet('#entrySheet');
  }
  // 和原来不一样的字段；没改就是空对象。
  function entryPatch(entry) {
    const patch = {};
    const name = $('#e_name').value.trim();
    const kcal = round1(parseFloat($('#e_kcal').value));
    if (name !== entry.name) patch.name = name;
    if (kcal !== round1(entry.calories)) patch.calories = kcal;
    return patch;
  }
  function syncEntrySaveBtn() {
    const entry = todayEntries.find(e => e.id === editingEntryId);
    $('#entrySaveBtn').disabled = !entry || Object.keys(entryPatch(entry)).length === 0;
  }
  async function handleSaveEntry() {
    const btn = $('#entrySaveBtn');
    const id = editingEntryId;
    const entry = todayEntries.find(e => e.id === id);
    if (!entry) { closeEntryEdit(); return; } // 开着弹层时这条被删了或跨了午夜
    if (btn.disabled) return;
    const patch = entryPatch(entry);
    if (patch.name === '') { toast('请输入食物名称'); return; }
    if ('calories' in patch && !(patch.calories >= 0 && isFinite(patch.calories))) { toast('请输入有效的热量值'); return; }
    btn.disabled = true; btn.textContent = '保存中…';
    const updated = await updateEntryFields(id, patch);
    btn.textContent = '保存';
    if (updated) {
      renderToday();
      if (editingEntryId === id) closeEntryEdit();
      toast('已保存', 'ok');
    }
    syncEntrySaveBtn();
  }
  // 副标题去重：「来自冰箱」「AI 估算」由左侧图标表达，直接输入的「95 大卡」和右侧数字重复。
  function entryDetail(e) {
    let d = (e.detail || '').replace(/\s*·\s*来自冰箱$/, '');
    if (d === 'AI 估算' || d === '手动补录') d = '';
    if (e.mode === 'direct' && /^[\d.]+ 大卡$/.test(d)) d = '';
    return d;
  }
  const ENTRY_ICONS = { ai: 'sparkles', fridge: 'fridge', quantity: 'scale', direct: 'flame' };
  function entryKind(e) {
    if (e.mode === 'ai') return 'ai';
    if (e.fridge_item_id || /来自冰箱/.test(e.detail || '')) return 'fridge';
    if (e.mode === 'quantity') return 'quantity';
    return 'direct';
  }
  // 圆环 + 摘要数字。renderToday 和运动量输入框的实时回显共用。
  function paintSummary(total, target) {
    const remaining = target - total;
    const over = total > target;
    $('#totalToday').textContent = fmt(total);
    const ringText = fmt(Math.abs(remaining));
    $('#remaining').textContent = ringText;
    // 圆环内圈放不下 32px 的「2,313.9」：按字符估宽（数字约 0.64em，逗号和小数点约 0.32em），超过 86px 就缩小字号。
    const ringEm = [...ringText].reduce((w, c) => w + (/\d/.test(c) ? 0.64 : 0.32), 0);
    $('#remaining').style.fontSize = Math.min(32, Math.floor(86 / ringEm)) + 'px';
    $('#remainingLabel').textContent = over ? '超出' : '剩余';
    const pct = target > 0 ? Math.min(100, (total / target) * 100) : 0;
    $('#progressBar').style.strokeDashoffset = String(100 - pct);
    document.querySelector('.summary-card').classList.toggle('over', over);
  }
  function fridgeKcalLabel(item) {
    return `${round1(item.kcal)} 大卡 / ${FRIDGE_BASIS_LABEL[item.basis]}`;
  }
  // 容量追踪：volume_total_ml > 0 = 开启。返回 {total, used}，未开启返回 null。
  function volumeInfo(item) {
    if (!item) return null;
    const total = Number(item.volume_total_ml);
    if (!isFinite(total) || total <= 0) return null;
    let used = Number(item.volume_used_ml);
    if (!isFinite(used) || used < 0) used = 0;
    return { total, used };
  }
  // 进度文本跟着计量走：100g/ml 的按克（和摄入量单位一致），每份的按份。
  function volumeText(vol, item) {
    if (item && item.basis === 'per_serving') {
      return `${round1(vol.used)} / ${round1(vol.total)} 份`;
    }
    return `${round1(vol.used)} / ${round1(vol.total)} g`;
  }
  function buildVolumeProgress(vol, item) {
    const wrap = document.createElement('div');
    wrap.className = 'vol-track';
    const bar = document.createElement('div');
    bar.className = 'vol-bar';
    const fill = document.createElement('div');
    fill.className = 'vol-fill';
    fill.style.width = Math.min(100, (vol.used / vol.total) * 100) + '%';
    bar.appendChild(fill);
    const text = document.createElement('div');
    text.className = 'vol-text';
    text.textContent = volumeText(vol, item);
    wrap.appendChild(bar);
    wrap.appendChild(text);
    return wrap;
  }
  // 余量追踪两种计量都支持，同一对列（volume_total_ml / volume_used_ml）
  // 在「每份」条目上按份解释。这里只按计量方式切换字段文案。
  function updateVolumeFieldVisibility() {
    const perServing = $('#f_basis').value === 'per_serving';
    $('#f_volume_title').textContent = perServing ? '余量追踪' : '总量追踪';
    $('#f_volume').placeholder = perServing ? '一包总份数，选填' : '一瓶总克数，选填';
  }
  // 过期日徽标：已过期红色，3 天内橙色，其余灰色。
  function expiryBadge(dateStr) {
    if (!dateStr) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(y, m - 1, d) - t) / 86400000);
    const b = document.createElement('span');
    b.className = 'badge' + (days < 0 ? ' expired' : days <= 3 ? ' soon' : '');
    b.textContent = days < 0 ? '已过期' : days === 0 ? '今天过期' : days <= 3 ? `${days} 天后过期` : `${m}/${d} 过期`;
    return b;
  }
  function renderFridge() {
    persistSnapshot();
    populateFridgePicker();
    const list = $('#fridgeList');
    list.innerHTML = '';
    if (fridgeItems.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '冰箱是空的';
      list.appendChild(li);
      return;
    }
    for (const item of fridgeItems) {
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.className = 'entry-main';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = item.name;
      const detail = document.createElement('div');
      detail.className = 'detail';
      detail.textContent = fridgeKcalLabel(item);
      const badge = expiryBadge(item.expiry_date);
      if (badge) detail.appendChild(badge);
      left.appendChild(name);
      left.appendChild(detail);
      const vol = volumeInfo(item);
      if (vol) left.appendChild(buildVolumeProgress(vol, item));

      const actions = document.createElement('div');
      actions.className = 'actions';
      if (vol) {
        const resetBtn = document.createElement('button');
        resetBtn.className = 'edit';
        resetBtn.appendChild(icon('reset'));
        resetBtn.title = item.basis === 'per_serving' ? '进度归零（换新一包）' : '进度归零（换新一瓶）';
        resetBtn.addEventListener('click', async () => {
          const updated = await updateFridgeItem(item.id, { volume_used_ml: 0 });
          if (updated) renderFridge();
        });
        actions.appendChild(resetBtn);
      }
      const editBtn = document.createElement('button');
      editBtn.className = 'edit';
      editBtn.appendChild(icon('pencil'));
      editBtn.title = '编辑';
      editBtn.addEventListener('click', () => enterFridgeEdit(item));
      const delBtn = document.createElement('button');
      delBtn.className = 'delete';
      delBtn.appendChild(icon('trash'));
      delBtn.title = '删除';
      delBtn.addEventListener('click', () => handleDeleteFridge(item));
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      li.appendChild(left);
      li.appendChild(actions);
      list.appendChild(li);
    }
  }
  function populateFridgePicker() {
    const sel = $('#q_fridge_item');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    if (fridgeItems.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '（冰箱里没有食物）';
      sel.appendChild(opt);
    } else {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '（请选择）';
      sel.appendChild(placeholder);
      for (const item of fridgeItems) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.name}（${fridgeKcalLabel(item)}）`;
        sel.appendChild(opt);
      }
    }
    if (prev && fridgeItems.some(it => it.id === prev)) {
      sel.value = prev;
    }
    renderFridgeChips();
    updateFridgePickerInfo();
    updateFridgePreview();
  }
  // 「从冰箱选择」：上面一行是最常用的几个胶囊，一点就选；下面的 #q_fridge_item 下拉框
  // 列出全部食物，弹出系统选择器，食物多的时候比横滑找快。下拉框是唯一的数据源，
  // 胶囊只负责改它的值并派发 change。
  const FRIDGE_CHIP_COUNT = 6;
  // 从冰箱添加的记录 detail 都以「来自冰箱」结尾，按食物名累计次数和最近一次日期。
  function countFridgeUse(acc, row) {
    if (!row || !row.name || !/来自冰箱$/.test(row.detail || '')) return;
    const u = acc[row.name] || (acc[row.name] = { n: 0, last: '' });
    u.n++;
    if ((row.date || '') > u.last) u.last = row.date || '';
  }
  // 首页胶囊的顺序：最常吃的在前；次数一样看最近一次；都没吃过的保持冰箱里的原顺序。
  function fridgeItemsByUse() {
    const use = {};
    for (const k in fridgeUseHistory) use[k] = { n: fridgeUseHistory[k].n, last: fridgeUseHistory[k].last };
    const today = currentDate || todayStr();
    for (const e of todayEntries) countFridgeUse(use, { name: e.name, detail: e.detail, date: today });
    return fridgeItems
      .map((item, i) => ({ item, i, u: use[item.name] || { n: 0, last: '' } }))
      .sort((a, b) => (b.u.n - a.u.n) || (b.u.last > a.u.last ? 1 : b.u.last < a.u.last ? -1 : 0) || (a.i - b.i))
      .map(x => x.item);
  }
  function renderFridgeChips() {
    const wrap = $('#q_fridge_chips');
    if (!wrap) return;
    wrap.innerHTML = '';
    // 冰箱空着时下拉框会写「冰箱里没有食物」，这里留空，CSS 把整行收起来。
    for (const item of fridgeItemsByUse().slice(0, FRIDGE_CHIP_COUNT)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.id = item.id;
      b.textContent = item.name;
      b.addEventListener('click', () => {
        const sel = $('#q_fridge_item');
        sel.value = sel.value === item.id ? '' : item.id; // 再点一次取消选择
        sel.dispatchEvent(new Event('change'));
      });
      wrap.appendChild(b);
    }
  }
  function syncFridgeChips() {
    const id = $('#q_fridge_item').value;
    $$('#q_fridge_chips .chip').forEach(c => c.classList.toggle('active', c.dataset.id === id));
  }
  // 添加成功后的浮动提示：第一行是加了什么，第二行是还剩多少（或冰箱余量变化）。
  function remainingLine() {
    const remaining = targetIntake() - entriesTotal(todayEntries);
    return {
      over: remaining < 0,
      text: remaining >= 0 ? `还剩 ${fmt(remaining)} 大卡` : `超出 ${fmt(-remaining)} 大卡`,
    };
  }
  function showLastEntryToast(entry, extraNote) {
    const r = remainingLine();
    showToast(`<div class="toast-icon">${iconHtml('check')}</div>`
      + `<div class="toast-body"><div class="toast-row"><b>${escapeHtml(entry.name)}</b><span class="toast-kcal">+${fmt(entry.calories)} 大卡</span></div>`
      + `<div class="toast-row sub"><span class="rem">${r.text}</span>${extraNote ? `<span>${escapeHtml(extraNote)}</span>` : ''}</div></div>`,
      r.over ? 'over' : '');
  }
  // AI 一次性添加多项：只有一项时回退到单项提示。
  function showLastEntriesToast(entries) {
    if (!entries || entries.length === 0) return;
    if (entries.length === 1) { showLastEntryToast(entries[0]); return; }
    const r = remainingLine();
    const itemsKcal = entries.reduce((s, e) => s + Number(e.calories), 0);
    showToast(`<div class="toast-icon">${iconHtml('check')}</div>`
      + `<div class="toast-body"><div class="toast-row"><b>${entries.length} 项食物</b><span class="toast-kcal">+${fmt(itemsKcal)} 大卡</span></div>`
      + `<div class="toast-row sub"><span class="rem">${r.text}</span></div></div>`,
      r.over ? 'over' : '');
  }
  function renderStats() {
    // 改过往日数据（补录/改运动/标放纵）会改累计缺口，而那些路径只调 renderStats；
    // 在这里顺手刷新今日页顶部的目标横幅。
    renderGoalBanner();
    const days = statsRange === 'week' ? 7 : 14;
    const bmr = profile ? profile.bmr : 0;
    const defaultExercise = profile ? profile.exercise : 0;
    // 统计区间一律不含今天：循环从 i=days 取到 i=1（即昨天起向前 days 天）
    // 每天的「差额」= 当日摄入 − 当日消耗（消耗 = BMR + 当天运动）。
    // 没记录食物的天直接跳过；当天没有运动快照就回退到当前默认运动量。
    const series = [];
    for (let i = days; i >= 1; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const total = historyData[dateStr] || 0;
      const dExercise = historyExercise[dateStr] != null ? historyExercise[dateStr] : defaultExercise;
      const expenditure = bmr + dExercise;
      const cheat = cheatDays.has(dateStr);
      const recorded = total > 0;
      series.push({
        date: dateStr,
        total,
        expenditure,
        cheat,
        diff: recorded ? (total - expenditure) : null,
        recorded,
      });
    }
    // 放纵日不计入统计（日均差额 / 超额天数 / 参考线缩放都跳过它）。
    const recordedSeries = series.filter(s => s.recorded && !s.cheat);
    const avgDiff = recordedSeries.length
      ? recordedSeries.reduce((a, b) => a + b.diff, 0) / recordedSeries.length
      : 0;
    const overCount = recordedSeries.filter(s => s.diff > 0).length;
    // 区间内只要有放纵日，日均差额就失去参考意义：不显示平均数，
    // 改为提示存在几天放纵日。
    const cheatCount = series.filter(s => s.cheat).length;
    const avgCls = recordedSeries.length === 0 ? '' : avgDiff > 0 ? ' over' : avgDiff < 0 ? ' under' : '';
    const avgItem = cheatCount > 0
      ? `<div class="item"><div class="lab">日均差额</div><div class="num cheat">—</div><div class="note">含 ${cheatCount} 天放纵日</div></div>`
      : `<div class="item"><div class="lab">日均差额</div><div class="num${avgCls}">${formatSignedKcal(avgDiff)}</div></div>`;
    $('#statsSummary').innerHTML = `
      ${avgItem}
      <div class="item"><div class="lab">超额</div><div class="num${overCount > 0 ? ' over' : ''}">${overCount}<small>天</small></div></div>
    `;

    const chart = $('#chart');
    chart.innerHTML = '';
    // 参考线档位：±300 / ±500 / ±1000。
    // 只在数据真的越过该档位时才画 —— 例如没有任何一天 ≥ +300，就不画 +300 线。
    // 负侧（缺口）和正侧（盈余）分别判断。
    const refLevels = [300, 500, 1000];
    const maxPosDiff = recordedSeries.reduce((a, b) => Math.max(a, b.diff), 0);
    const maxNegDiff = recordedSeries.reduce((a, b) => Math.max(a, -b.diff), 0);
    const maxAbsDiff = Math.max(maxPosDiff, maxNegDiff);
    // 防 0 除：没数据时 scale 取 1，反正也没柱子要画。
    const maxScale = Math.max(maxAbsDiff, 1) * 1.1;
    const refRows = [];
    for (const lvl of refLevels) {
      if (maxNegDiff >= lvl) refRows.push({ value: -lvl, sign: '−', cls: 'neg' });
      if (maxPosDiff >= lvl) refRows.push({ value: lvl, sign: '+', cls: 'pos' });
    }
    for (const r of refRows) {
      const line = document.createElement('div');
      line.className = `chart-ref chart-ref--${r.cls}`;
      // 零线在 50%；正值往上偏移，负值往下偏移
      const offsetPct = (Math.abs(r.value) / maxScale) * 50;
      line.style.top = r.value < 0
        ? `calc(50% + ${offsetPct}%)`
        : `calc(50% - ${offsetPct}%)`;
      const titlePrefix = r.value < 0 ? '目标缺口' : '盈余参考';
      line.title = `${titlePrefix} ${r.sign}${Math.abs(r.value)} 大卡`;
      const lab = document.createElement('span');
      lab.className = 'chart-ref-label';
      lab.textContent = `${r.sign}${Math.abs(r.value)}`;
      line.appendChild(lab);
      chart.appendChild(line);
    }
    for (const s of series) {
      const slot = document.createElement('div');
      slot.className = 'bar-slot';
      // 点柱子（含空白天）打开往日详情，可查看并编辑当天摄入/运动。
      slot.addEventListener('click', () => openDayDetail(s.date));
      const posHalf = document.createElement('div');
      posHalf.className = 'bar-half pos';
      const negHalf = document.createElement('div');
      negHalf.className = 'bar-half neg';
      if (s.cheat) {
        // 放纵日：零线上画一个特殊标记，不画差额柱子。
        const mark = document.createElement('div');
        mark.className = 'bar-cheat';
        mark.title = `${s.date}: 放纵日（不计入统计）`;
        mark.appendChild(icon('cake'));
        slot.appendChild(mark);
      } else if (s.recorded) {
        const diff = s.diff;
        const bar = document.createElement('div');
        bar.className = 'bar ' + (diff >= 0 ? 'over' : 'under');
        const heightPct = Math.min(100, Math.abs(diff) / maxScale * 100);
        bar.style.height = Math.max(2, heightPct) + '%';
        bar.title = `${s.date}: 摄入 ${round1(s.total)} − 消耗 ${round1(s.expenditure)} = ${formatSignedKcal(diff)} 大卡`;
        if (days <= 7) {
          const val = document.createElement('span');
          val.className = 'bar-value';
          val.textContent = formatSignedKcal(diff);
          bar.appendChild(val);
        }
        if (diff >= 0) posHalf.appendChild(bar);
        else negHalf.appendChild(bar);
      }
      const lab = document.createElement('span');
      lab.className = 'bar-label';
      lab.textContent = formatDateShort(s.date);
      slot.appendChild(posHalf);
      slot.appendChild(negHalf);
      slot.appendChild(lab);
      chart.appendChild(slot);
    }

    const list = $('#historyList');
    list.innerHTML = '';
    // 有摄入记录或被标为放纵日的天都列出来（放纵日单独标注，不显示差额）。
    const withData = series.filter(s => s.recorded || s.cheat).slice().reverse();
    if (withData.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '暂无记录';
      list.appendChild(li);
    } else {
      for (const s of withData) {
        const li = document.createElement('li');
        li.classList.add('clickable');
        li.addEventListener('click', () => openDayDetail(s.date));
        const dateSpan = document.createElement('span');
        dateSpan.className = 'date';
        dateSpan.textContent = formatDateMid(s.date);
        const totalSpan = document.createElement('span');
        if (s.cheat) {
          totalSpan.className = 'total cheat';
          totalSpan.textContent = '放纵日';
        } else {
          const diff = s.diff;
          let cls = 'total';
          if (diff > 0) cls += ' over';
          else if (diff < 0) cls += ' under';
          totalSpan.className = cls;
          totalSpan.innerHTML = `${formatSignedKcal(diff)}<small>大卡</small>`;
        }
        li.appendChild(dateSpan);
        li.appendChild(totalSpan);
        list.appendChild(li);
      }
    }
  }
  function renderSettings() {
    if (!settingsDraft.deficit) $('#deficitInput').value = round1(deficit);
    const wcInput = $('#weightCurrentInput');
    const wtInput = $('#weightTargetInput');
    if (!settingsDraft.weight) {
      wcInput.value = weightCurrent != null ? round1(weightCurrent) : '';
      wtInput.value = weightTarget != null ? round1(weightTarget) : '';
    }
    if (profile) wcInput.placeholder = String(round1(profile.weight));
    if (profile) {
      $('#settingsBmr').textContent = fmt(profile.bmr);
      const exLabel = round1(profile.exercise);
      const exNow = round1(dailyExercise);
      $('#settingsExercise').textContent = exNow === exLabel
        ? exLabel
        : `${exNow}（默认 ${exLabel}）`;
      $('#settingsDeficit').textContent = round1(deficit);
      $('#settingsTarget').textContent = fmt(targetIntake());
      const shownWeight = weightCurrent != null ? weightCurrent : profile.weight;
      $('#settingsBodyInfo').innerHTML = [
        ['性别', profile.gender, ''], ['年龄', ageFrom(profile.birthday, todayStr()), '岁'],
        ['身高', profile.height, 'cm'], ['体重', round1(shownWeight), 'kg'],
      ].map(([k, v, u]) => `<div class="metric"><span class="metric-label">${k}</span><span class="metric-val">${escapeHtml(v)}<small>${u}</small></span></div>`).join('');
    }
  }

  // 输入框和已保存的值不一样 = 有草稿，展开「取消 / 保存」；改回原值就收起。
  function syncSettingsDraft() {
    const differs = (sel, saved) => {
      const el = $(sel);
      if (el.value === '') return saved != null || el.validity.badInput;
      return saved == null || parseFloat(el.value) !== round1(saved);
    };
    settingsDraft.deficit = differs('#deficitInput', deficit);
    settingsDraft.weight = differs('#weightCurrentInput', weightCurrent) || differs('#weightTargetInput', weightTarget);
    paintSettingsDraft();
  }
  function paintSettingsDraft() {
    $('#deficitSaveBar').classList.toggle('open', settingsDraft.deficit);
    $('#weightSaveBar').classList.toggle('open', settingsDraft.weight);
  }
  // 丢掉草稿（取消、保存成功、登出），输入框回到已保存的值。
  function clearSettingsDraft(key) {
    settingsDraft[key] = false;
    paintSettingsDraft();
    const el = document.activeElement;
    if (el && el.closest && el.closest('#tab-settings .card')) el.blur();
    renderSettings();
  }

  // ---------- Day detail (往日查看 / 编辑) ----------
  // 统计图/历史列表只画昨天往前，所以这里 date 永远是过去的某天，
  // 不会等于 currentDate；涉及今天的分支只是防御性兜底。
  function closeDayDetail() {
    dayDetailDate = null;
    dayDetailEntries = [];
    closeSheet('#dayDetailOverlay');
  }
  function dayExerciseInfo(date) {
    const def = profile ? profile.exercise : 0;
    if (date === currentDate) {
      return { value: dailyExercise, isOverride: dailyExercise !== def, def };
    }
    if (historyExercise[date] != null) return { value: historyExercise[date], isOverride: true, def };
    return { value: def, isOverride: false, def };
  }
  function dayDetailTotal() {
    return dayDetailEntries.reduce((s, e) => s + Number(e.calories), 0);
  }
  // 把当天合计同步进统计图的数据源。今天不在图里（用 todayEntries），跳过。
  function syncHistoryTotal(date) {
    if (date === currentDate) return;
    const sum = dayDetailTotal();
    if (sum > 0) historyData[date] = sum; else delete historyData[date];
    historyFoods[date] = dayDetailEntries.map(e => ({ name: e.name, calories: Number(e.calories) }));
  }
  function dayExHintText(date) {
    const ex = dayExerciseInfo(date);
    return ex.isOverride ? `默认 ${fmt(ex.def)} 大卡，清空即恢复` : '';
  }
  async function openDayDetail(date) {
    dayDetailDate = date;
    $('#dayDetailDate').textContent = formatDateMid(date);
    $('#dayDetailEntries').innerHTML = '<li class="empty">加载中…</li>';
    $('#dayDetailCheat').checked = cheatDays.has(date);
    const ex = dayExerciseInfo(date);
    $('#dayDetailExercise').value = round1(ex.value);
    $('#dayDetailExHint').textContent = dayExHintText(date);
    $('#dayDetailSummary').innerHTML = '';
    openSheet('#dayDetailOverlay');
    try {
      dayDetailEntries = await fetchEntriesForDate(date);
    } catch (e) {
      console.warn('[openDayDetail] fetch failed:', e);
      dayDetailEntries = [];
    }
    if (dayDetailDate !== date) return; // 期间被关掉/换了天
    renderDayDetailEntries();
    updateDayDetailSummary();
  }
  function updateDayDetailSummary() {
    if (!dayDetailDate) return;
    const total = dayDetailTotal();
    const ex = dayExerciseInfo(dayDetailDate);
    const expenditure = (profile ? profile.bmr : 0) + ex.value;
    const diff = total - expenditure;
    const cheat = $('#dayDetailCheat').checked;
    const diffHtml = cheat
      ? `<div class="item"><div class="lab">差额</div><div class="num cheat">—</div></div>`
      : `<div class="item"><div class="lab">差额</div><div class="num ${diff > 0 ? 'over' : 'under'}">${formatSignedKcal(diff)}</div></div>`;
    $('#dayDetailSummary').innerHTML = `
      <div class="item"><div class="lab">摄入</div><div class="num">${fmt(total)}</div></div>
      <div class="item"><div class="lab">消耗</div><div class="num">${fmt(expenditure)}</div></div>
      ${diffHtml}
    `;
  }
  function renderDayDetailEntries() {
    const list = $('#dayDetailEntries');
    list.innerHTML = '';
    if (dayDetailEntries.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '当天没有摄入记录';
      list.appendChild(li);
      return;
    }
    for (const e of dayDetailEntries) {
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.className = 'dd-entry-left';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = e.name;
      left.appendChild(name);
      if (entryDetail(e)) {
        const detail = document.createElement('div');
        detail.className = 'detail';
        detail.textContent = entryDetail(e);
        left.appendChild(detail);
      }
      const right = document.createElement('div');
      right.className = 'dd-entry-right';
      const kcalInput = document.createElement('input');
      kcalInput.type = 'number';
      kcalInput.inputMode = 'decimal';
      kcalInput.className = 'dd-kcal';
      kcalInput.value = round1(e.calories);
      kcalInput.addEventListener('change', () => handleEditEntryKcal(e, kcalInput));
      const unit = document.createElement('span');
      unit.className = 'dd-unit';
      unit.textContent = '大卡';
      const del = document.createElement('button');
      del.className = 'delete';
      del.appendChild(icon('trash'));
      del.title = '删除';
      del.addEventListener('click', () => handleDeleteDayEntry(e));
      right.appendChild(kcalInput);
      right.appendChild(unit);
      right.appendChild(del);
      li.appendChild(left);
      li.appendChild(right);
      list.appendChild(li);
    }
  }
  function refreshAfterDayEdit(date) {
    syncHistoryTotal(date);
    updateDayDetailSummary();
    renderStats();
    if (date === currentDate) renderToday();
  }
  async function handleEditEntryKcal(entry, input) {
    const v = parseFloat(input.value);
    if (!isFinite(v) || v < 0) { input.value = round1(entry.calories); return; }
    const newVal = round1(v);
    if (newVal === round1(entry.calories)) return;
    const updated = await updateEntryCalories(entry.id, newVal);
    if (!updated) { input.value = round1(entry.calories); return; }
    entry.calories = updated.calories;
    input.value = round1(updated.calories);
    refreshAfterDayEdit(dayDetailDate);
  }
  async function handleDeleteDayEntry(entry) {
    const ok = await deleteEntryById(entry.id);
    if (!ok) return;
    dayDetailEntries = dayDetailEntries.filter(e => e.id !== entry.id);
    renderDayDetailEntries();
    refreshAfterDayEdit(dayDetailDate);
  }
  async function handleAddDayEntry() {
    if (!dayDetailDate) return;
    const name = $('#dayDetailAddName').value.trim() || '未命名';
    const v = parseFloat($('#dayDetailAddKcal').value);
    if (!isFinite(v) || v <= 0) { toast('请输入有效大卡数'); return; }
    const btn = $('#dayDetailAddBtn');
    btn.disabled = true; const old = btn.textContent; btn.textContent = '补录中…';
    const entry = await insertEntryForDate(dayDetailDate, {
      name, calories: round1(v), mode: 'direct', detail: '手动补录',
    });
    btn.disabled = false; btn.textContent = old;
    if (!entry) return;
    dayDetailEntries.unshift(entry);
    $('#dayDetailAddName').value = '';
    $('#dayDetailAddKcal').value = '';
    renderDayDetailEntries();
    refreshAfterDayEdit(dayDetailDate);
  }
  async function handleDayDetailExercise() {
    if (!requireSession()) return;
    const input = $('#dayDetailExercise');
    const date = dayDetailDate;
    const def = profile ? profile.exercise : 0;
    if (input.value === '' || !isFinite(parseFloat(input.value))) {
      delete historyExercise[date];
      if (date === currentDate) dailyExercise = def;
      await clearDailyExerciseInDb(date);
    } else {
      let v = round1(parseFloat(input.value));
      if (v < 0) v = 0;
      if (v > MAX_PLAUSIBLE_EXERCISE) v = MAX_PLAUSIBLE_EXERCISE;
      historyExercise[date] = v;
      if (date === currentDate) dailyExercise = v;
      await saveDailyExerciseToDb(date, v);
    }
    const ex = dayExerciseInfo(date);
    input.value = round1(ex.value);
    $('#dayDetailExHint').textContent = dayExHintText(date);
    updateDayDetailSummary();
    renderStats();
    if (date === currentDate) renderToday();
  }
  async function handleDayDetailCheat() {
    if (!requireSession()) return;
    const date = dayDetailDate;
    const on = $('#dayDetailCheat').checked;
    if (on) cheatDays.add(date); else cheatDays.delete(date);
    await setCheatDayInDb(date, on);
    updateDayDetailSummary();
    renderStats();
    if (date === currentDate) updateCheatButton();
  }
  function setupDayDetailEvents() {
    $('#dayDetailClose').addEventListener('click', closeDayDetail);
    $('#dayDetailOverlay').addEventListener('click', (e) => {
      if (e.target === $('#dayDetailOverlay')) closeDayDetail();
    });
    $('#dayDetailCheat').addEventListener('change', handleDayDetailCheat);
    $('#dayDetailExercise').addEventListener('change', handleDayDetailExercise);
    $('#dayDetailAddBtn').addEventListener('click', handleAddDayEntry);
  }

  // ---------- Form handlers ----------
  async function handleAddDirect() {
    const name = $('#d_name').value.trim() || '未命名';
    const amount = parseFloat($('#d_amount').value);
    const unit = $('#d_unit').value;
    if (!isFinite(amount) || amount <= 0) { toast('请输入有效数值'); return; }
    const kcal = unit === 'kj' ? amount * KJ_TO_KCAL : amount;
    const detail = unit === 'kj' ? `${round1(amount)} kJ` : `${round1(amount)} 大卡`;
    const btn = $('#addDirectBtn');
    btn.disabled = true; const old = btn.textContent; btn.textContent = '添加中…';
    const entry = await addEntry({ name, calories: round1(kcal), mode: 'direct', detail });
    btn.disabled = false; btn.textContent = old;
    if (entry) {
      $('#d_name').value = '';
      $('#d_amount').value = '';
      $('#d_name').focus();
      renderToday();
      showLastEntryToast(entry);
    }
  }
  async function handleAddQuantity() {
    const btn = $('#addQuantityBtn');
    const name = $('#q_name').value.trim() || '未命名';
    const amount = parseFloat($('#q_amount').value);
    const unit = $('#q_unit').value;
    const per100 = parseFloat($('#q_per100').value);
    const energyUnit = $('#q_energy_unit').value;
    if (!isFinite(amount) || amount <= 0) { toast('请输入有效摄入量'); return; }
    if (!isFinite(per100) || per100 < 0) { toast('请输入每 100 单位的能量值'); return; }
    const per100Kcal = energyUnit === 'kj' ? per100 * KJ_TO_KCAL : per100;
    const kcal = (amount / 100) * per100Kcal;
    const energyLabel = energyUnit === 'kj' ? '千焦' : '大卡';
    const detail = `${round1(amount)}${unit} × ${round1(per100)} ${energyLabel}/100${unit}`;
    const payload = { name, calories: round1(kcal), mode: 'quantity', detail };
    btn.disabled = true; const old = btn.textContent; btn.textContent = '添加中…';
    const entry = await addEntry(payload);
    btn.disabled = false; btn.textContent = old;
    if (entry) {
      $('#q_name').value = '';
      $('#q_amount').value = '';
      $('#q_per100').value = '';
      updateQuantityPreview();
      $('#q_name').focus();
      renderToday();
      showLastEntryToast(entry);
    }
  }
  async function handleAddFromFridge() {
    const btn = $('#addFridgeEntryBtn');
    const item = getSelectedFridgeItem();
    if (!item) { toast('请先选择冰箱里的食物'); return; }
    const amount = getFridgeAmount();
    if (!isFinite(amount) || amount <= 0) { toast('请输入有效摄入量'); return; }
    let kcal, detail;
    if (item.basis === 'per_serving') {
      kcal = amount * Number(item.kcal);
      detail = `${round1(amount)} 份 × ${round1(item.kcal)} 大卡/份 · 来自冰箱`;
    } else {
      kcal = (amount / 100) * Number(item.kcal);
      detail = `${round1(amount)}g × ${round1(item.kcal)} 大卡/100g · 来自冰箱`;
    }
    const payload = { name: item.name, calories: round1(kcal), mode: 'quantity', detail };
    // 开启了余量追踪的条目：把本次的量（100g/ml 条目是克，每份条目是份数）
    // 和条目 id 记在 entry 上，之后删除这条今日记录时能把进度退回去。
    const vol = volumeInfo(item);
    if (vol) {
      payload.fridge_item_id = item.id;
      payload.amount_ml = round1(amount);
    }
    btn.disabled = true; const old = btn.textContent; btn.textContent = '添加中…';
    const entry = await addEntry(payload);
    let volNote = '';
    if (entry) {
      if (vol) {
        // 累加进度；达到总量取模归零（超出的部分算进下一瓶）。
        let newUsed = round1(vol.used + round1(amount));
        const finished = newUsed >= vol.total;
        if (finished) newUsed = round1(newUsed % vol.total);
        const updated = await updateFridgeItem(item.id, { volume_used_ml: newUsed });
        if (updated) {
          renderFridge();
          const nv = volumeInfo(updated);
          const perServing = item.basis === 'per_serving';
          const doneText = perServing ? '这包吃完了' : '这瓶喝完了';
          const nextText = perServing ? '新一包' : '新一瓶';
          volNote = finished
            ? `${doneText}${nv && nv.used > 0 ? `，${nextText} ${volumeText(nv, updated)}` : ''}`
            : `进度 ${volumeText(nv, updated)}`;
        }
      }
    }
    // 等余量也写完再放开按钮：否则这段空档里连按回车会把同一份再加一次。
    btn.disabled = false; btn.textContent = old;
    if (entry) {
      $('#q_fridge_amount').value = '';
      updateFridgePreview();
      $('#q_fridge_amount').focus();
      renderToday();
      showLastEntryToast(entry, volNote);
    }
  }
  // 摄入量留空时默认按 1 计（1 份 / 1g / 1ml）；手动输入的值优先。
  function getFridgeAmount() {
    const raw = $('#q_fridge_amount').value.trim();
    if (raw === '') return 1;
    return parseFloat(raw);
  }
  function getSelectedFridgeItem() {
    const id = $('#q_fridge_item').value;
    if (!id) return null;
    return fridgeItems.find(it => it.id === id) || null;
  }
  function updateFridgePickerInfo() {
    const info = $('#q_fridge_info');
    const unitEl = $('#q_fridge_unit');
    if (!info || !unitEl) return;
    syncFridgeChips();
    const item = getSelectedFridgeItem();
    if (!item) {
      info.textContent = '';
      info.classList.remove('has-pick');
      unitEl.textContent = '克';
      return;
    }
    info.innerHTML = '';
    const kc = document.createElement('span');
    kc.textContent = fridgeKcalLabel(item);
    info.appendChild(kc);
    const vol = volumeInfo(item);
    if (vol) info.appendChild(buildVolumeProgress(vol, item));
    const badge = expiryBadge(item.expiry_date);
    if (badge) info.appendChild(badge);
    info.classList.add('has-pick');
    // 单位跟着计量走，不用选：「每份」按份，「100g/ml」统一按克。
    unitEl.textContent = item.basis === 'per_serving' ? '份' : '克';
  }
  // 冰箱弹层「直接添加 / AI 估算」切换。编辑已有食物时只有直接添加，分段整个藏起来。
  function setFridgeMode(mode) {
    fridgeMode = mode === 'ai' ? 'ai' : 'direct';
    const ai = fridgeMode === 'ai' && !editingFridgeId;
    $('#fridgeModeSeg').classList.toggle('hidden', !!editingFridgeId);
    $$('#fridgeModeSeg .seg').forEach((b, i) => {
      const on = b.dataset.fmode === (ai ? 'ai' : 'direct');
      b.classList.toggle('active', on);
      if (on) $('#fridgeModeSeg').style.setProperty('--i', i);
    });
    $('#fridgeDirect').classList.toggle('hidden', ai);
    $('#fridgeAi').classList.toggle('hidden', !ai);
    syncFridgeAddBtn();
  }
  // 右上角「添加」：AI 模式下要先有估算结果才能点。
  function syncFridgeAddBtn() {
    const ai = fridgeMode === 'ai' && !editingFridgeId;
    $('#addFridgeBtn').disabled = ai && !fridgeAi.estimate;
  }
  function resetFridgeForm() {
    editingFridgeId = null;
    $('#fridgeFormTitle').textContent = '添加到冰箱';
    $('#addFridgeBtn').textContent = '添加';
    clearAiPanel(fridgeAi);
    setFridgeMode(fridgeMode);
    $('#f_name').value = '';
    $('#f_kcal').value = '';
    $('#f_unit').value = 'kj';
    $('#f_basis').value = 'per_serving';
    $('#f_volume').value = '';
    $('#f_expiry').value = '';
    syncSegSelect($('#f_unit'));
    syncSegSelect($('#f_basis'));
    updateVolumeFieldVisibility();
  }
  function enterFridgeEdit(item) {
    editingFridgeId = item.id;
    $('#fridgeFormTitle').textContent = '编辑食物';
    $('#addFridgeBtn').textContent = '保存';
    setFridgeMode(fridgeMode); // editingFridgeId 已设：只显示直接添加，分段藏起来
    openSheet('#fridgeSheet');
    $('#f_name').value = item.name;
    // 入库一律是 kcal，所以编辑回填时单位也固定 kcal——避免回填 kJ 时再换一次算。
    $('#f_kcal').value = round1(item.kcal);
    $('#f_unit').value = 'kcal';
    $('#f_basis').value = item.basis;
    const vol = volumeInfo(item);
    $('#f_volume').value = vol ? round1(vol.total) : '';
    syncSegSelect($('#f_unit'));
    syncSegSelect($('#f_basis'));
    updateVolumeFieldVisibility();
    $('#f_expiry').value = item.expiry_date || '';
  }
  // 底部弹层（冰箱表单、往日详情）。打开时记下触发它的元素，关上后把焦点还回去。
  let sheetReturnFocus = null;
  function openSheet(sel) {
    const el = $(sel);
    if (!el.classList.contains('hidden')) return;
    sheetReturnFocus = document.activeElement;
    el.classList.remove('hidden');
    document.body.classList.add('sheet-open');
  }
  function closeSheet(sel) {
    const el = $(sel);
    if (el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    document.body.classList.toggle('sheet-open', !!$('.sheet-overlay:not(.hidden)'));
    if (sheetReturnFocus && sheetReturnFocus.focus) { try { sheetReturnFocus.focus({ preventScroll: true }); } catch (_) {} }
    sheetReturnFocus = null;
  }
  function closeFridgeSheet() {
    resetFridgeForm();
    closeSheet('#fridgeSheet');
  }
  async function handleAddOrSaveFridge() {
    if (fridgeMode === 'ai' && !editingFridgeId) { await handleAddFridgeAi(); return; }
    const name = $('#f_name').value.trim();
    const rawKcal = parseFloat($('#f_kcal').value);
    const unit = $('#f_unit').value;
    const basis = $('#f_basis').value;
    const expiry = $('#f_expiry').value || null;
    if (!name) { toast('请输入食物名称'); return; }
    if (!isFinite(rawKcal) || rawKcal <= 0) { toast('请输入有效的热量值'); return; }
    const kcal = round1(unit === 'kj' ? rawKcal * KJ_TO_KCAL : rawKcal);
    // 余量追踪：100g/ml 条目填一瓶总量（克），每份条目填一包总份数；
    // 留空/无效 = 不追踪，顺手把已用量归零，免得之后重新开启时冒出上一瓶/包的旧进度。
    const rawVol = parseFloat($('#f_volume').value);
    const volumeTotal = (isFinite(rawVol) && rawVol > 0) ? round1(rawVol) : null;
    const btn = $('#addFridgeBtn');
    btn.disabled = true; const old = btn.textContent;
    btn.textContent = editingFridgeId ? '保存中…' : '添加中…';
    let ok = null;
    if (editingFridgeId) {
      const patch = { name, kcal, basis, expiry_date: expiry, volume_total_ml: volumeTotal };
      // 关掉追踪，或者计量方式变了（ml 和份互换，旧的已用量单位对不上），进度归零。
      const orig = fridgeItems.find(it => it.id === editingFridgeId);
      if (volumeTotal == null || (orig && orig.basis !== basis)) patch.volume_used_ml = 0;
      ok = await updateFridgeItem(editingFridgeId, patch);
    } else {
      ok = await addFridgeItem({ name, kcal, basis, expiry_date: expiry, volume_total_ml: volumeTotal });
    }
    btn.disabled = false; btn.textContent = old;
    if (ok) {
      closeFridgeSheet();
      renderFridge();
    }
  }
  async function handleDeleteFridge(item) {
    if (!confirm(`确定从冰箱里删除「${item.name}」？`)) return;
    await removeFridgeItem(item.id);
    // 删的恰好是正在编辑那项，退出编辑态。
    if (editingFridgeId === item.id) closeFridgeSheet();
    renderFridge();
  }
  // ---------- AI 估算面板 ----------
  // 只剩冰箱弹层里的「AI 估算」在用（首页那份并进了菠萝小猪）。元素按 id 取，都是 fa_ / fa 前缀。
  // onChange(panel) 在「有没有可添加的估算结果」变化时调用（冰箱用它控制右上角「添加」）。
  function makeAiPanel(ids, onChange) {
    const el = {};
    for (const k in ids) el[k] = ids[k] ? $('#' + ids[k]) : null;
    return { el, estimate: null, images: [], onChange: onChange || null };
  }
  const fridgeAi = makeAiPanel({
    description: 'fa_description', pick: 'faPickImageBtn', paste: 'faPasteImageBtn', file: 'fa_image_file',
    thumbs: 'fa_thumbs', estimateBtn: 'faEstimateBtn', error: 'fa_error', result: 'fa_result', items: 'fa_items',
    total: 'fa_total', kcal: 'fa_kcal', reasoning: 'fa_reasoning', model: 'fa_model',
    reasoningText: 'fa_reasoning_text', addBtn: null,
  }, () => syncFridgeAddBtn());
  function aiChanged(p) { if (p.onChange) p.onChange(p); }
  // 只清掉上一次估算结果（结果区/推理/添加按钮），不动图片和报错。
  function invalidateAiEstimate(p) {
    p.estimate = null;
    p.el.result.classList.add('hidden');
    p.el.items.innerHTML = '';
    p.el.total.classList.add('hidden');
    p.el.reasoning.classList.add('hidden');
    p.el.reasoningText.textContent = '';
    if (p.el.addBtn) p.el.addBtn.classList.add('hidden');
    aiChanged(p);
  }
  function resetAiPanel(p) {
    invalidateAiEstimate(p);
    p.el.error.classList.add('hidden');
    p.el.error.textContent = '';
  }
  // 连描述和图片一起清空（添加成功后、关掉冰箱弹层时）。
  function clearAiPanel(p) {
    p.el.description.value = '';
    p.images = [];
    renderAiThumbs(p);
    resetAiPanel(p);
  }
  // 估算结果旁边展示「用了哪个模型 + 它是怎么算的」。
  function renderAiReasoning(p, model, text) {
    const box = p.el.reasoning;
    if (!text) { box.classList.add('hidden'); return; }
    p.el.model.textContent = model || '未知模型';
    p.el.reasoningText.textContent = text;
    box.classList.remove('hidden');
  }
  // ---------- AI 图片输入 ----------
  const MAX_AI_IMAGES = 4;
  function renderAiThumbs(p) {
    const wrap = p.el.thumbs;
    wrap.innerHTML = '';
    p.images.forEach((img, idx) => {
      const thumb = document.createElement('div');
      thumb.className = 'ai-thumb';
      const im = document.createElement('img');
      im.src = img.dataUrl;
      im.alt = '食物图片';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ai-thumb-remove';
      rm.textContent = '×';
      rm.setAttribute('aria-label', '移除图片');
      rm.addEventListener('click', () => {
        p.images.splice(idx, 1);
        renderAiThumbs(p);
        invalidateAiEstimate(p);
      });
      thumb.appendChild(im);
      thumb.appendChild(rm);
      wrap.appendChild(thumb);
    });
  }
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('读取失败'));
      reader.readAsDataURL(file);
    });
  }
  async function addAiImageFiles(p, files) {
    const imgs = Array.from(files || []).filter(f => f && f.type && f.type.startsWith('image/'));
    if (imgs.length === 0) return;
    let hitLimit = false;
    for (const f of imgs) {
      if (p.images.length >= MAX_AI_IMAGES) { hitLimit = true; break; }
      try {
        const dataUrl = await fileToDataUrl(f);
        p.images.push({ dataUrl });
      } catch (e) {
        showAiError(p, '图片读取失败：' + (e.message || e));
      }
    }
    renderAiThumbs(p);
    invalidateAiEstimate(p);
    if (hitLimit) showAiError(p, `最多添加 ${MAX_AI_IMAGES} 张图片`);
  }
  async function handleAiPasteImageBtn(p) {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      showAiError(p, '当前浏览器不支持读取剪贴板，请直接用 Ctrl/⌘+V 粘贴');
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const it of items) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (type) {
          const blob = await it.getType(type);
          files.push(new File([blob], 'clipboard', { type }));
        }
      }
      if (files.length === 0) { showAiError(p, '剪贴板里没有图片'); return; }
      addAiImageFiles(p, files);
    } catch (e) {
      showAiError(p, '读取剪贴板失败：' + (e.message || e) + '（可改用 Ctrl/⌘+V）');
    }
  }
  // Ctrl/⌘+V 粘贴图片：小猪弹层开着就给小猪；冰箱弹层开着且在 AI 模式就给冰箱那份。
  function handleAiPaste(e) {
    const toPig = !$('#voiceSheet').classList.contains('hidden');
    const p = !toPig && !$('#fridgeSheet').classList.contains('hidden') && fridgeMode === 'ai' && !editingFridgeId ? fridgeAi : null;
    if (!toPig && !p) return;
    const clip = e.clipboardData;
    if (!clip || !clip.items) return;
    const files = [];
    for (const it of clip.items) {
      if (it.kind === 'file' && it.type && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length) return;
    e.preventDefault();
    if (toPig) addVoiceImageFiles(files); else addAiImageFiles(p, files);
  }
  function renderAiItems(p, items) {
    const ul = p.el.items;
    ul.innerHTML = '';
    for (const it of items) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = it.name;
      const kcal = document.createElement('span');
      kcal.className = 'kcal';
      kcal.textContent = round1(it.calories);
      li.appendChild(name);
      li.appendChild(kcal);
      ul.appendChild(li);
    }
    // 只有一项时合计行是冗余的，藏起来；两项及以上才显示。
    const total = items.reduce((s, it) => s + Number(it.calories), 0);
    p.el.kcal.textContent = round1(total);
    p.el.total.classList.toggle('hidden', items.length < 2);
  }
  function showAiError(p, msg) {
    p.estimate = null;
    p.el.result.classList.add('hidden');
    if (p.el.addBtn) p.el.addBtn.classList.add('hidden');
    const el = p.el.error;
    el.textContent = msg;
    el.classList.remove('hidden');
    aiChanged(p);
  }
  // 调边缘函数估算热量，冰箱弹层的 AI 估算在用。
  // 成功返回 { items: [{name, calories}], model, reasoning }；失败抛 Error，message 就是给用户看的那句。
  async function requestAiEstimate(description, images) {
    let res;
    try {
      const body = { description, images: images || [] };
      res = await sb.functions.invoke('estimate-calories', { body });
    } catch (e) {
      throw new Error('网络异常：' + (e.message || e));
    }
    const { data, error } = res;
    if (error) {
      // Edge function returned non-2xx; try to read the structured error body for the detail
      let msg = error.message || 'AI 估算失败';
      let detail = '';
      try {
        const ctx = error.context;
        if (ctx && typeof ctx.json === 'function') {
          const body = await ctx.json();
          if (body && body.error) msg = body.error;
          if (body && body.detail) detail = body.detail;
        }
      } catch (parseErr) {
        detail = '(无法读取响应体: ' + (parseErr.message || parseErr) + ')';
      }
      console.error('estimate-calories failed:', msg, detail);
      throw new Error(detail ? `${msg}\n${detail}` : msg);
    }
    // 新格式 {items: [{name, calories}, ...]}；如果 edge function 还没更新，
    // 旧格式 {name, calories} 也能升级成单元素数组继续走。
    let items = null;
    if (data && Array.isArray(data.items)) {
      items = data.items
        .filter(it => it && typeof it.name === 'string' && typeof it.calories === 'number' && it.calories >= 0)
        .map(it => ({ name: it.name, calories: round1(it.calories) }));
    } else if (data && typeof data.calories === 'number') {
      items = [{ name: data.name || description, calories: round1(data.calories) }];
    }
    if (!items || items.length === 0) {
      throw new Error('AI 返回格式异常: ' + JSON.stringify(data).slice(0, 200));
    }
    return { items, model: data && data.model, reasoning: data && (data.reasoning || data.raw) };
  }
  async function handleEstimateAi(p) {
    const description = p.el.description.value.trim();
    if (!description && p.images.length === 0) { showAiError(p, '请输入食物描述或添加图片'); return; }
    const btn = p.el.estimateBtn;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '估算中…';
    p.el.error.classList.add('hidden');
    try {
      const r = await requestAiEstimate(description, p.images.map(i => i.dataUrl));
      p.estimate = { items: r.items };
      renderAiItems(p, r.items);
      renderAiReasoning(p, r.model, r.reasoning);
      p.el.result.classList.remove('hidden');
      if (p.el.addBtn) p.el.addBtn.classList.remove('hidden');
      aiChanged(p);
    } catch (e) {
      showAiError(p, e.message || String(e));
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
  // 冰箱弹层的 AI 模式：估算出的每一项按「每份」存进冰箱，热量就是估算值。
  // 计量、余量、过期日之后可以在编辑里改。
  async function handleAddFridgeAi() {
    const p = fridgeAi;
    if (!p.estimate || !p.estimate.items || p.estimate.items.length === 0) {
      toast('先点「估算」');
      return;
    }
    const btn = $('#addFridgeBtn');
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '添加中…';
    const added = [];
    for (const it of p.estimate.items) {
      const row = await addFridgeItem({
        name: it.name, kcal: round1(it.calories), basis: 'per_serving',
        expiry_date: null, volume_total_ml: null,
      });
      if (!row) break; // addFridgeItem 已经提示过错误；已成功的那几项保留
      added.push(row);
    }
    btn.disabled = false;
    btn.textContent = old;
    if (added.length === 0) { syncFridgeAddBtn(); return; }
    renderFridge();
    if (added.length === p.estimate.items.length) {
      closeFridgeSheet();
      const title = added.length === 1 ? added[0].name : `${added.length} 项食物`;
      showToast(`<div class="toast-icon">${iconHtml('check')}</div>`
        + `<div class="toast-body"><div class="toast-row"><b>${escapeHtml(title)}</b></div>`
        + `<div class="toast-row sub"><span>已放进冰箱</span></div></div>`, '');
    } else {
      // 只存进去一部分：把已存的从结果里去掉，剩下的留着可以再点「添加」重试。
      p.estimate.items = p.estimate.items.slice(added.length);
      renderAiItems(p, p.estimate.items);
      syncFridgeAddBtn();
    }
  }

  // ---------- 语音记录 ----------
  // 底部的菠萝小猪按钮打开 #voiceSheet，是一个聊天界面：对话（#vc_log）在上面一人一句往下排，
  // 输入区固定在最底下，和微信一样：左边切换键盘 / 语音，语音模式下中间是「按住 说话」，右边选图片。
  // 录音交给 transcribe 边缘函数（OpenAI gpt-transcribe）转成字。不用浏览器自带的语音识别：
  // iOS 27 的 Safari 第二次起就听不到声音（WebKit 321436）。
  // 转出来的字（或者直接打的字）整句交给 pig-agent 边缘函数（Opus 5.6），连同今天的记录、冰箱和最近几天的数据。
  // 也可以附图片（饭的照片、营养成分表、订单截图），小猪看图估热量；只发图不说话也行。
  // 小猪回「说什么 + 打算做哪些操作」：记吃的、改 / 删今天的记录、冰箱的增删改；只是问问题或要分析时没有操作。
  // 只是记吃的就直接写库，给一个撤销按钮；有改、删、动冰箱的先列出来，点了确定才写。前端不按字面去猜这句话是什么意思，全听小猪的。
  // 浏览器不能录音、或者 transcribe 没部署 / 没配 key 时，不显示切换按钮，只打字（键盘上的听写照样能用）。
  const canRecord = !!(window.AudioWorkletNode && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const VOICE_READY_KEY = 'calorie_calc_voice_ready'; // 上次问到的「语音能不能用」，下次打开不用等
  const VOICE_MODE_KEY = 'calorie_calc_voice_mode'; // 上次用的是 'voice' 还是 'text'，下次打开接着用
  const VOICE_MAX_SECONDS = 60;
  const VOICE_MIN_SECONDS = 0.5; // 比这还短的当成误触
  // rec：正在录的那一段 { stream, ctx, chunks, samples, peak, downAt, t0 }。downAt 是按下的时刻，t0 是麦克风接好的时刻。tick：录音计时器。
  // micOk：这次打开网页以来麦克风成功打开过。
  // seq：每开始一轮识别 / 估算就加一，回来的结果对不上号就丢掉（中途关了弹层、又重说了一遍）。
  // openSeq：每开 / 关一次弹层加一，晚到的开场白对不上号就不用。
  // plan：小猪打算做、等用户点确定的那条消息（null = 没有），接着说别的就作废。
  // dialog：这次打开弹层以来说过的话，带给小猪当上下文（「把它改成 200」里的「它」）。
  // chatKey：对话属于哪个账号、哪天、哪一餐。关了重开还在；换了餐再问候一句，换了天或账号就清空。
  // images：这一句要附的图片（[{ dataUrl }]），小猪回了话就清掉；出错时留着，方便重试。
  const voice = { state: 'idle', rec: null, micOk: false, seq: 0, plan: null, tick: 0, closing: null, chatKey: '', greetSig: '', openSeq: 0, dialog: [], images: [] };

  // ---- 小猪的开场白 ----
  // 按钟点猜是哪一餐。key 也用来判断「换了一餐，开场白该重新要了」。
  function voiceMealSlot(hour) {
    if (hour >= 5 && hour < 10) return { key: 'breakfast', hi: '早上好呀', ask: '吃早餐了没有？' };
    if (hour >= 10 && hour < 11) return { key: 'morning', hi: '上午好呀', ask: '加餐了吗？' };
    if (hour >= 11 && hour < 14) return { key: 'lunch', hi: '中午啦', ask: '吃午饭了没有？' };
    if (hour >= 14 && hour < 17) return { key: 'afternoon', hi: '下午好呀', ask: '吃下午茶了吗？' };
    if (hour >= 17 && hour < 21) return { key: 'dinner', hi: '晚上好呀', ask: '吃晚饭了没有？' };
    return { key: 'night', hi: '这么晚啦', ask: '吃夜宵了吗？' };
  }
  // 本地拼的开场白：只在 Claude 那句要不到（接口失败、等太久）时才用，平时不显示。
  // ctx: { hour, target, eaten, cheat }
  function localVoiceGreeting(ctx) {
    const slot = voiceMealSlot(ctx.hour);
    const remaining = ctx.target - ctx.eaten;
    let tip;
    if (!(ctx.target > 0)) tip = '想记点什么？';
    else if (ctx.cheat) tip = '今天是放纵日，放心吃，吃了什么？';
    else if (remaining < 0) tip = `今天已经超了 ${fmt(-remaining)} 大卡，这顿轻一点，吃了什么？`;
    else if (!(ctx.eaten > 0)) tip = '今天还一口没记，想记点什么？';
    else if (remaining < ctx.target * 0.2) tip = `只剩 ${fmt(remaining)} 大卡了，吃清淡点，吃了什么？`;
    else tip = `还剩 ${fmt(remaining)} 大卡，吃了什么？`;
    return `${slot.hi}，${slot.ask}${tip}`;
  }

  const vcSheet = () => $('#voiceSheet .voice-sheet');
  // Claude 写的开场白按「哪天、哪一餐、记了几条、吃了多少、目标多少」缓存：这些没变就不重新要。
  // failed 记下要失败过的那个 sig，免得后台预取一直重试。
  const voiceGreet = { sig: '', text: '', inflight: null, inflightSig: '', failed: '', timer: null };
  const VOICE_GREET_WAIT_MS = 6000; // 开场白最多等这么久
  // 今天已经记下的东西，给 AI 看的简表。todayEntries 是新的在前，这里按时间先后排。
  function todayEntriesBrief() {
    return todayEntries.slice(0, 30).reverse().map(e => ({
      time: formatTime(e.created_at), name: String(e.name || ''), calories: Math.round(Number(e.calories) || 0),
    }));
  }
  function voiceGreetContext() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return {
      hour: d.getHours(),
      now: `${d.getHours()}:${pad(d.getMinutes())}`,
      target: Math.round(targetIntake()),
      eaten: Math.round(entriesTotal(todayEntries)),
      cheat: cheatDays.has(currentDate || todayStr()),
      entries: todayEntriesBrief(),
    };
  }
  function voiceGreetSig(ctx) {
    const uid = session && session.user ? session.user.id : '';
    return [uid, currentDate || todayStr(), voiceMealSlot(ctx.hour).key, ctx.entries.length, ctx.eaten, ctx.target, ctx.cheat ? 1 : 0].join('|');
  }
  // 向边缘函数要一句开场白（Haiku，不思考）。成功返回文字并记进缓存，失败返回 ''，不抛错、不提示。
  function fetchVoiceGreeting(ctx, sig) {
    if (voiceGreet.inflight && voiceGreet.inflightSig === sig) return voiceGreet.inflight;
    const p = (async () => {
      try {
        const { data, error } = await sb.functions.invoke('voice-greeting', {
          body: { now: ctx.now, target: ctx.target, eaten: ctx.eaten, cheat: ctx.cheat, entries: ctx.entries },
        });
        const text = !error && data && typeof data.greeting === 'string' ? data.greeting.trim().slice(0, 60) : '';
        if (!text) { voiceGreet.failed = sig; return ''; }
        voiceGreet.sig = sig; voiceGreet.text = text; voiceGreet.failed = '';
        primeVoiceGreeting();
        return text;
      } catch (_) {
        voiceGreet.failed = sig;
        return '';
      } finally {
        if (voiceGreet.inflight === p) { voiceGreet.inflight = null; voiceGreet.inflightSig = ''; }
      }
    })();
    voiceGreet.inflight = p;
    voiceGreet.inflightSig = sig;
    return p;
  }
  // 后台先要好：页面加载完、记录有变化之后隔一会儿要一次，这样点开弹层时多半已经有了。
  // renderToday 每次都会调到这里，所以要防抖；页面在后台时不要。
  function scheduleVoiceGreetPrefetch() {
    if (voiceGreet.timer) clearTimeout(voiceGreet.timer);
    voiceGreet.timer = setTimeout(() => {
      voiceGreet.timer = null;
      if (!session || !profile || document.visibilityState !== 'visible') return;
      const ctx = voiceGreetContext();
      const sig = voiceGreetSig(ctx);
      if (sig === voiceGreet.sig || sig === voiceGreet.failed) return;
      fetchVoiceGreeting(ctx, sig);
    }, 2500);
  }
  function setVoiceState(state) {
    voice.state = state;
    vcSheet().dataset.state = state;
    $('#vcHoldBtn').disabled = state === 'thinking';
    $('#vcPhotoBtn').disabled = state === 'thinking';
    if (state !== 'listening') hideTalk();
    syncVoiceCompose();
  }
  function setVoiceHint(text) {
    $('#vc_hint').textContent = text;
  }
  // ---- 聊天记录 ----
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // 滚到最新那条消息的开头（后面放得下就到底），小猪答得长时从头往下读。滚动和面板长高都带动画。
  // change：要改的内容。先量好旧位置再改，才能从旧位置滑过去。change 里再调 scrollChat 会并进同一次动画。
  // toEnd：键盘弹起来时用，直接看最后几行。instant：不要动画，刚打开面板时用。keep：只动内容，不挪位置。
  //
  // 动画的做法：高度和滚动位置一步到位，再用 transform 把画面摆回旧样子、滑到新样子，每一帧都不用重新排版。
  // Safari 27.3 起，每一帧要在 Safari 自己的主线程上把所有在动的层挨个摆一遍，那里同时还在弹键盘、开麦克风，
  // 所以在动的层越少越好：最多五层，别再往上加。也别加遮罩、阴影、整层淡变，那些要显卡每帧多画一遍。
  // 五个位移（px，都滑到 0）：sheet 整张面板（键盘顶上来、宽屏居中时底边会动）、top 上半的顶边、
  // edge 输入区的顶边（底色用 scaleY 拉长缩短，纯色看不出来）、dock 输入框的顶边（变高变矮时）、rows 对话内容。
  // top、edge、dock 是在 sheet 之上再加的。
  const CHAT_GLIDE = { duration: 420, easing: 'cubic-bezier(.32, .72, 0, 1)' };
  const KB_GLIDE = { duration: 400, easing: 'cubic-bezier(.38, .7, .125, 1)' }; // 贴近 iPhone 键盘自己的曲线
  let chatGlide = null;
  let chatBatching = false;
  function endChatGlide() {
    chatGlide = null;
    vcSheet().classList.remove('gliding', 'tucked', 'clipped');
  }
  // iPhone 的 Safari 平时按 60 帧放网页动画，只有画面上有东西动得够快（每秒 480 点以上）才升到 120 帧
  // （WebKit 的 RemoteAnimationVisibility）。淡变和滑到末尾那段都不够快，会掉回 60。
  // 所以动画期间让一个看不见的小点跟着快跑，整段就都是 120 帧。放完就停，不多耗电。
  let hzUntil = 0, hzAnim = null;
  function smooth120(ms) {
    const now = performance.now();
    if (now + ms <= hzUntil || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    hzUntil = now + ms;
    if (hzAnim) hzAnim.cancel();
    hzAnim = $('#vcHz').animate({ transform: ['translateX(0)', 'translateX(240px)'] },
      { duration: 240, iterations: Math.ceil(ms / 240), direction: 'alternate' });
  }
  // 停掉正在滑的，返回它停在哪，下一次从那里接着滑。
  function stopChatGlide() {
    const at = { sheet: 0, top: 0, edge: 0, dock: 0, rows: 0 };
    if (!chatGlide) return at;
    const { from, anims } = chatGlide;
    const p = anims[0].effect.getComputedTiming().progress; // 已经算上缓动
    const left = p == null ? 0 : 1 - p;
    for (const k in at) at[k] = from[k] * left;
    anims.forEach(a => a.cancel());
    endChatGlide();
    return at;
  }
  function scrollChat({ change, toEnd, instant, keep, glide = CHAT_GLIDE } = {}) {
    if (chatBatching) { if (change) change(); return; }
    const scroller = $('#vc_scroll');
    const sheet = vcSheet();
    const dock = $('#voiceSheet .vc-dock');
    const upper = $('#voiceSheet .vc-upper');
    const compose = $('#voiceSheet .vc-compose');
    const box = () => {
      const h = sheet.offsetHeight;
      const edge = dock.offsetTop - h; // 从面板底边往上量
      return { top: sheet.offsetTop, bottom: sheet.offsetTop + h, h, edge, dock: edge + upper.offsetTop + compose.offsetTop };
    };
    const at = stopChatGlide();
    const b0 = box();
    const s0 = scroller.scrollTop;
    if (change) {
      chatBatching = true;
      try { change(); } finally { chatBatching = false; }
    }
    const b1 = box();
    const last = $('#vc_log').lastElementChild;
    const bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const s1 = keep ? Math.min(bottom, s0)
      : last && !toEnd ? Math.min(bottom, Math.max(0, last.offsetTop - 8)) : bottom;
    scroller.scrollTop = s1;
    if (instant || $('#voiceSheet').classList.contains('hidden') || !b0.h || !b1.h || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const from = { sheet: b0.bottom + at.sheet - b1.bottom };
    from.top = b0.top + at.sheet + at.top - b1.top - from.sheet;
    from.edge = b0.edge + at.edge - b1.edge;
    from.dock = b0.dock + at.dock - b1.dock;
    // 离得很远时只滑最后一屏多一点，不然一路飞过去，中间的内容也来不及画。
    const far = window.innerHeight;
    from.rows = Math.max(-far, Math.min(far, s1 - s0 + at.rows));
    // 输入区往下最多藏到底下那排后面，再多就从面板底边漏出来了。起步那一下本来就快，差这一点看不出来。
    from.dock = Math.min(from.dock, $('#vc_bar').offsetHeight);
    from.edge = Math.min(from.edge, from.dock);
    // 对话框变矮时（键盘弹出来），滑的这段时间先让上半往输入区底下多伸一截，不然中间会空出一块。
    // 最多伸到面板底边，还差的一点由输入区的底色补上，这样不用裁。
    const dockH = dock.offsetHeight;
    const tuck = Math.min(dockH - 6, Math.max(0, Math.ceil(from.edge - from.top)));
    from.edge = Math.min(from.edge, from.top + tuck);
    const anims = [];
    const play = (node, prop, v0, v1) => anims.push(node.animate({ [prop]: [v0, v1] }, glide));
    // 用 translate 而不是 transform：面板自己滑上来的动画占着 transform，两个要能叠加。
    const slide = (node, y) => { if (Math.abs(y) >= 0.5) play(node, 'translate', `0 ${y}px`, '0 0'); };
    slide(sheet, from.sheet);
    slide($('#voiceSheet .vc-panel'), from.top);
    if (Math.abs(from.edge) >= 0.5) play($('#voiceSheet .vc-dock-bg'), 'scale', `1 ${(b1.edge + from.edge) / b1.edge}`, '1 1');
    slide(upper, from.dock);
    slide($('#vc_log'), from.rows);
    if (!anims.length) return;
    smooth120(glide.duration);
    if (tuck) sheet.style.setProperty('--tuck', tuck + 'px');
    sheet.classList.add('gliding');
    sheet.classList.toggle('tucked', tuck > 0);
    // 一下子长高很多（来了条长回答）：上半会从输入区底下穿出去，这时才裁。
    sheet.classList.toggle('clipped', from.top > dockH - 34);
    const g = { from, anims };
    chatGlide = g;
    anims[0].onfinish = () => { if (chatGlide === g) endChatGlide(); };
  }
  // ---- 键盘 ----
  // iPhone 的键盘盖在页面上面，不会把页面顶短：把弹层抬到键盘上方，底下的发送按钮才看得见。
  // Safari 常常等键盘动画放完了才告诉网页键盘多高（WebKit 265578），等它再抬就慢半拍。
  // 所以点输入框的那一下就按上次的键盘高度先抬，和键盘一起上去；等 Safari 报了准数再对齐。收起时同理。
  const KB_KEY = 'calorie_calc_kb_h';
  // 切换键盘 / 语音时用：面板按键盘的高度先抬 / 先放。没有 visualViewport 的浏览器上什么都不做。
  const voiceKb = { raise() {}, drop() {} };
  function setupVoiceKeyboard() {
    const vv = window.visualViewport;
    if (!vv) return;
    const input = $('#vc_text');
    const overlay = $('#voiceSheet');
    const isOpen = () => !overlay.classList.contains('hidden') && !voice.closing;
    const isIPhone = /iPhone/.test(navigator.userAgent);
    let kb = 0;
    let waiting = null; // 先抬 / 先放之后，等 Safari 报数的定时器
    const measure = () => {
      const covered = window.innerHeight - vv.offsetTop - vv.height;
      return vv.scale < 1.05 && covered > 80 ? Math.round(covered) : 0;
    };
    // 横竖屏各记各的。没见过键盘的 iPhone 先按屏幕高度估一个。
    const guess = () => {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(KB_KEY)) || {}; } catch (_) {}
      const h = saved[window.innerWidth];
      if (h != null) return h;
      return isIPhone && window.innerHeight > window.innerWidth ? Math.round(screen.height * 0.4) : 0;
    };
    const remember = (h) => {
      try {
        const saved = JSON.parse(localStorage.getItem(KB_KEY)) || {};
        if (saved[window.innerWidth] === h) return;
        saved[window.innerWidth] = h;
        localStorage.setItem(KB_KEY, JSON.stringify(saved));
      } catch (_) {}
    };
    const lift = (h) => {
      if (h === kb) return; // 键盘没变，只是页面在动：别打断正在看的位置
      kb = h;
      scrollChat({
        toEnd: h > 0,
        glide: KB_GLIDE,
        change: () => {
          overlay.style.setProperty('--kb', h + 'px');
          overlay.classList.toggle('kb-open', h > 0);
        },
      });
    };
    const settle = () => {
      clearTimeout(waiting);
      waiting = null;
      const h = measure();
      // 点了输入框却没有键盘（接了实体键盘）：记下来，下次就不先抬了。
      if (document.activeElement === input && isOpen()) remember(h);
      lift(h);
    };
    const expect = (h) => {
      if (waiting) clearTimeout(waiting);
      waiting = setTimeout(settle, 1200);
      lift(h);
    };
    const onViewport = () => {
      // 动画途中报的还是旧状态（或者半截的高度），先不理；方向对了才算数。
      if (waiting && (measure() > 0) !== (kb > 0)) return;
      settle();
    };
    const onFocus = () => { if (isOpen() && !kb) { const h = guess(); if (h) expect(h); } };
    voiceKb.raise = onFocus;
    voiceKb.drop = () => { if (kb) expect(0); };
    vv.addEventListener('resize', onViewport);
    vv.addEventListener('scroll', onViewport);
    input.addEventListener('focus', onFocus);
    input.addEventListener('blur', () => {
      // 失焦可能马上又聚焦回来，等一帧再看
      requestAnimationFrame(() => { if (kb && document.activeElement !== input) expect(0); });
    });
    // 手指点输入框：自己来聚焦，不让 Safari 把整页往上推，那会和面板上滑打架。
    // 已经聚焦（在挪光标）、长按（粘贴）、滑动的都不管。
    let tap = null;
    input.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      tap = e.touches.length === 1 && document.activeElement !== input ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
    }, { passive: true });
    input.addEventListener('touchend', (e) => {
      const t = e.changedTouches[0];
      if (!tap || e.timeStamp - tap.at > 350 || Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > 10) return;
      e.preventDefault();
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }
  // 加一条消息。who: 'me' / 'pig'。一开始只有跳动的小点，用 fillMsg 填内容。
  function addMsg(who) {
    const row = el('div', 'vc-msg waiting ' + who);
    if (who === 'pig') {
      const pig = el('div', 'vc-pig');
      pig.setAttribute('aria-hidden', 'true');
      const img = el('img');
      img.src = 'pig.png?v=20260707a';
      img.alt = '';
      pig.appendChild(img);
      row.appendChild(pig);
    }
    const body = el('div', 'vc-body');
    const dots = el('div', 'vc-bubble vc-dots');
    dots.append(el('i'), el('i'), el('i'));
    body.appendChild(dots);
    row.appendChild(body);
    scrollChat({ change: () => $('#vc_log').appendChild(row) });
    return row;
  }
  // parts：字符串（一个气泡）或现成的元素，空的跳过。
  function fillMsg(row, ...parts) {
    scrollChat({ change: () => {
      row.classList.remove('waiting');
      row.querySelector('.vc-body').replaceChildren(
        ...parts.filter(Boolean).map(p => (typeof p === 'string' ? el('div', 'vc-bubble', p) : p)));
    } });
    return row;
  }
  // 小猪的长回答：一行一段，段首空两个字，段和段之间留一点距离。
  function longBubble(text) {
    const lines = String(text || '').split('\n').map(t => t.trim()).filter(Boolean);
    if (!lines.length) return null;
    const box = el('div', 'vc-bubble vc-long');
    lines.forEach(t => box.appendChild(el('p', '', t)));
    return box;
  }
  // 小猪的提示（没听清、出错了），不算对话内容。连着来几条只留最后一条。retry：给一个「重试」按钮。
  function pigNotice(text, retry) {
    let row = null;
    let btn = null;
    if (retry) {
      btn = el('button', 'tinted-btn', '重试');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (voice.state !== 'idle') return;
        row.remove();
        retry();
      });
    }
    scrollChat({ change: () => {
      const prev = $('#vc_log').lastElementChild;
      if (prev && prev.classList.contains('notice')) prev.remove();
      row = addMsg('pig');
      row.classList.add('notice');
      fillMsg(row, text, btn);
    } });
  }
  // 没东西可发时，发送按钮是灰的。
  function syncVoiceCompose() {
    const thinking = voice.state === 'thinking';
    const hasContent = $('#vc_text').value.trim() !== '' || voice.images.length > 0;
    $('#vcSendBtn').disabled = thinking || !hasContent;
    $('#vcSendPicsBtn').disabled = thinking;
  }
  // ---- 键盘 / 语音切换 ----
  const inVoiceMode = () => vcSheet().dataset.input === 'voice';
  // 按「能不能用语音」和「上次用的哪种」摆好输入区。弹层开着时带动画。
  // then：紧接着做的事（弹 / 收键盘），和切换并进同一次滑动：分成两次会互相打断，看着一顿。
  function applyVoiceMode(then) {
    const ready = voiceReady();
    const on = ready && localStorage.getItem(VOICE_MODE_KEY) === 'voice';
    const btn = $('#vcModeBtn');
    btn.classList.toggle('hidden', !ready);
    if (on === inVoiceMode()) return;
    const change = () => {
      vcSheet().dataset.input = on ? 'voice' : 'text';
      btn.setAttribute('aria-label', on ? '切换到键盘' : '切换到语音');
      if (then) then();
    };
    if ($('#voiceSheet').classList.contains('hidden')) change();
    else scrollChat({ toEnd: true, glide: KB_GLIDE, change });
  }
  function toggleVoiceMode() {
    if (voice.state === 'listening') return;
    const toVoice = !inVoiceMode();
    localStorage.setItem(VOICE_MODE_KEY, toVoice ? 'voice' : 'text');
    const input = $('#vc_text');
    if (toVoice) {
      applyVoiceMode(() => { voiceKb.drop(); input.blur(); });
      clearTimeout(voice.primeTimer);
      voice.primeTimer = setTimeout(primeMic, 1000); // 开麦克风会卡住手机一下，等动画和键盘都停了再说
    } else {
      // 切回键盘就直接能打字，和微信一样。先把面板抬起来再聚焦，Safari 就不用自己推页面。
      applyVoiceMode(() => { voiceKb.raise(); input.focus({ preventScroll: true }); });
    }
  }
  // 手指一抬就切，不等浏览器再补一个 click；按住滑开了不算。电脑上还是走 click。
  function onQuickTap(btn, fn) {
    btn.addEventListener('touchend', (e) => {
      if (btn.disabled || e.touches.length) return;
      e.preventDefault();
      const t = e.changedTouches[0];
      const r = btn.getBoundingClientRect();
      if (t.clientX > r.left - 12 && t.clientX < r.right + 12 && t.clientY > r.top - 12 && t.clientY < r.bottom + 12) fn();
    });
    btn.addEventListener('click', fn);
  }
  // 还没给过麦克风权限时，切到语音后先问一声，免得第一次按住说话时弹出来打断。
  async function primeMic() {
    const wanted = () => inVoiceMode() && voice.state === 'idle' && !$('#voiceSheet').classList.contains('hidden');
    if (voice.micOk || !wanted()) return;
    try {
      const p = await navigator.permissions.query({ name: 'microphone' });
      if (p.state !== 'prompt') return;
    } catch (_) {}
    if (!wanted()) return; // 已经按住在说了，那边会问
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(t => t.stop());
      voice.micOk = true;
    } catch (_) {} // 不给权限的话，按住说话时再告诉他怎么办
  }
  // ---- 小猪的图片 ----
  // 手机拍的照片动辄几 MB，发之前缩到长边 1568 以内的 JPEG：传得快，模型看得也一样清楚。
  // 浏览器解不开这张图（或者没有 canvas）就原样发。
  const VOICE_IMAGE_MAX_EDGE = 1568;
  async function shrinkImageFile(file) {
    try {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error('decode'));
          im.src = url;
        });
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) throw new Error('empty');
        const k = Math.min(1, VOICE_IMAGE_MAX_EDGE / Math.max(w, h));
        // 本来就小的 JPEG / PNG / WebP 不用重新压。
        if (k === 1 && file.size < 600 * 1024 && /^image\/(jpeg|png|webp|gif)$/.test(file.type)) return await fileToDataUrl(file);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * k));
        c.height = Math.max(1, Math.round(h * k));
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; // 透明底的 PNG 转 JPEG 时垫成白的
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        const out = c.toDataURL('image/jpeg', 0.85);
        if (out.startsWith('data:image/jpeg')) return out;
        throw new Error('encode');
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (_) {
      return fileToDataUrl(file);
    }
  }
  function renderVoiceThumbs() {
    const wrap = $('#vc_thumbs');
    vcSheet().classList.toggle('has-pics', voice.images.length > 0);
    wrap.innerHTML = '';
    voice.images.forEach((img, idx) => {
      const thumb = document.createElement('div');
      thumb.className = 'ai-thumb';
      const im = document.createElement('img');
      im.src = img.dataUrl;
      im.alt = '要发给小猪的图片';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ai-thumb-remove';
      rm.textContent = '×';
      rm.setAttribute('aria-label', '移除图片');
      rm.addEventListener('click', () => {
        if (voice.state === 'thinking') return;
        voice.images.splice(idx, 1);
        voiceImagesChanged();
      });
      thumb.appendChild(im);
      thumb.appendChild(rm);
      wrap.appendChild(thumb);
    });
  }
  // 图片加了 / 删了：正在录就停下。
  function voiceImagesChanged() {
    if (voice.state === 'listening') cancelVoiceListening();
    renderVoiceThumbs();
    syncVoiceCompose();
    setVoiceHint(voice.images.length ? '图加好了，可以直接发送' : voiceIdleHint());
    scrollChat();
  }
  async function addVoiceImageFiles(files) {
    if (voice.state === 'thinking') return;
    const imgs = Array.from(files || []).filter(f => f && f.type && f.type.startsWith('image/'));
    if (imgs.length === 0) return;
    const openSeq = voice.openSeq;
    let hitLimit = false, failed = '';
    const added = [];
    for (const f of imgs) {
      if (voice.images.length + added.length >= MAX_AI_IMAGES) { hitLimit = true; break; }
      try {
        added.push({ dataUrl: await shrinkImageFile(f) });
      } catch (e) {
        failed = '图片读取失败：' + (e.message || e);
      }
    }
    // 读图要一会儿：这期间弹层关了、或者已经发出去在等小猪了，就不要了。
    if (openSeq !== voice.openSeq || voice.state === 'thinking') return;
    voice.images.push(...added);
    voiceImagesChanged();
    if (failed) toast(failed);
    else if (hitLimit) toast(`最多添加 ${MAX_AI_IMAGES} 张图片`);
  }
  // 点图片按钮：系统的选图界面会打断录音，先把它停掉。
  function handleVoicePhotoBtn() {
    if (voice.state === 'thinking') return;
    if (voice.state === 'listening') cancelVoiceListening();
    $('#vc_image_file').click();
  }
  // 输入框跟着内容长高，最多 6 行（CSS 的 max-height），再多就在框里滚。
  // toEnd：字是识别 / 代码填进去的，滚到最后一行，让刚说的那几个字一直看得见。
  function fitVoiceText(toEnd) {
    const el = $('#vc_text');
    const top = el.scrollTop;
    // 改高度前先量：把高度设回 auto 会让浏览器把滚动位置清零，所以量完要自己放回去。
    const atEnd = toEnd || el.selectionEnd === el.value.length;
    el.style.height = 'auto';
    const h = el.scrollHeight;
    // 空的时候用 CSS 的最小高度（窄屏上占位文字会折行，不能按它量）；弹层还没显示时也量不出来。
    el.style.height = el.value && h > 0 ? Math.min(h, 158) + 'px' : '';
    el.scrollTop = atEnd ? el.scrollHeight : top;
  }
  function setVoiceText(text) {
    $('#vc_text').value = text;
    syncVoiceCompose();
    fitVoiceText(true);
  }
  const voiceReady = () => canRecord && localStorage.getItem(VOICE_READY_KEY) === '1';
  function voiceIdleHint() {
    return voiceReady() ? '' : '也可以用键盘上的听写';
  }
  // 问一下 transcribe 能不能用，能用才露出语音的切换按钮。网络不通就沿用上次的结果。
  async function checkVoiceReady() {
    if (!canRecord) return;
    const { data, error } = await sb.functions.invoke('transcribe', { body: { ping: true } });
    if (error && !error.context?.status) return;
    const ready = !error && !!data && data.ready === true;
    localStorage.setItem(VOICE_READY_KEY, ready ? '1' : '0');
    applyVoiceMode();
    if (voice.state === 'idle' && !voice.images.length) setVoiceHint(voiceIdleHint());
  }
  function resetVoice() {
    voice.seq++;
    stopVoiceRec();
    voice.plan = null;
    voice.dialog = [];
    voice.images = [];
    $('#vc_log').replaceChildren();
    renderVoiceThumbs();
    setVoiceText('');
    setVoiceState('idle');
  }
  // 停止录音。真正关麦克风等松手的动画走完再做，免得卡住动画；马上又要录的话先关干净。
  let freeMic = null;
  function stopVoiceRec() {
    if (freeMic) freeMic();
    const rec = voice.rec;
    voice.rec = null;
    clearInterval(voice.tick);
    if (!rec) return;
    const timer = setTimeout(() => freeMic && freeMic(), 350);
    freeMic = () => {
      freeMic = null;
      clearTimeout(timer);
      if (rec.stream) rec.stream.getTracks().forEach(t => t.stop());
      if (rec.ctx && rec.ctx.state !== 'closed') rec.ctx.close().catch(() => {});
    };
  }
  function voiceChatKeys(ctx) {
    const dayKey = [session.user.id, currentDate || todayStr()].join('|');
    return { dayKey, chatKey: dayKey + '|' + voiceMealSlot(ctx.hour).key };
  }
  // 对话里是不是只有 sig 对应的那句开场白
  const greetingShown = sig => voice.greetSig === sig && $('#vc_log').childElementCount === 1;
  // 开场白一拿到就先摆进（还没打开的）面板里排好，点小猪时直接滑上来。聊过了、正开着就不动。
  function primeVoiceGreeting() {
    if (!session || voice.state !== 'idle' || voice.dialog.length || !$('#voiceSheet').classList.contains('hidden')) return;
    const ctx = voiceGreetContext();
    const sig = voiceGreetSig(ctx);
    if (sig !== voiceGreet.sig || greetingShown(sig)) return;
    const { dayKey, chatKey } = voiceChatKeys(ctx);
    if (!voice.chatKey.startsWith(dayKey + '|')) resetVoice();
    voice.chatKey = chatKey;
    $('#vc_log').replaceChildren();
    fillMsg(addMsg('pig'), voiceGreet.text);
    voice.greetSig = sig;
  }
  function openVoice() {
    if (!requireSession()) return;
    const overlay = $('#voiceSheet');
    if (!overlay.classList.contains('hidden') && !voice.closing) return;
    if (voice.closing) { clearTimeout(voice.closing); voice.closing = null; overlay.classList.remove('closing'); overlay.classList.add('hidden'); }
    const ctx = voiceGreetContext();
    const sig = voiceGreetSig(ctx);
    const openSeq = ++voice.openSeq;
    const { dayKey, chatKey } = voiceChatKeys(ctx);
    if (!voice.chatKey.startsWith(dayKey + '|')) resetVoice();
    // 还没聊过（只有上次的开场白）就重新问候，不留着旧的那句。摆着的正好是这一句就不用动。
    else if (voice.state === 'idle' && !voice.dialog.length && !greetingShown(sig)) $('#vc_log').replaceChildren();
    const greet = voice.state === 'idle' && (!$('#vc_log').childElementCount || voice.chatKey !== chatKey);
    voice.chatKey = chatKey;
    applyVoiceMode();
    setVoiceHint(voiceIdleHint());
    openSheet('#voiceSheet');
    overlay.inert = false;
    smooth120(520);
    document.body.classList.add('pig-open');
    fitVoiceText(false);
    scrollChat({ instant: true });
    setTimeout(checkVoiceReady, 600); // 等面板滑完再去问，别占着它起步的那几帧
    if (!greet) return;
    // 开场白：缓存里有 Claude 写好的就直接用；没有就等它，先只有跳动的小点。
    // 接口失败、或者等了 VOICE_GREET_WAIT_MS 还没回来，才用本地拼的那句。
    const row = addMsg('pig');
    const ready = voiceGreet.sig === sig && voiceGreet.text;
    if (ready) { fillMsg(row, voiceGreet.text); voice.greetSig = sig; }
    scrollChat({ instant: true }); // 面板自己正在滑上来，里面就别再动了
    if (ready) return;
    let settled = false;
    const settle = (text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (openSeq === voice.openSeq) fillMsg(row, text || localVoiceGreeting(ctx));
      else row.remove();
    };
    const timer = setTimeout(() => settle(''), VOICE_GREET_WAIT_MS);
    fetchVoiceGreeting(ctx, sig).then(settle);
  }
  function closeVoice() {
    const overlay = $('#voiceSheet');
    if (overlay.classList.contains('hidden') || voice.closing) return;
    voice.openSeq++;
    // 已经发出去的让它做完，重开还能看到回答；正在录的就不要了。
    if (voice.state === 'listening') cancelVoiceListening();
    $('#vc_text').blur(); // 键盘和面板一起下去
    overlay.classList.add('closing');
    overlay.inert = true;
    smooth120(320);
    voice.closing = setTimeout(() => {
      voice.closing = null;
      document.body.classList.remove('pig-open');
      overlay.classList.remove('closing');
      closeSheet('#voiceSheet');
    }, 300);
  }
  // 录音直接拿麦克风的原始采样，自己拼成 WAV。不用 MediaRecorder：iPhone 上它打包出来的文件
  // OpenAI 有时认不出来（400 "Audio file might be corrupted or unsupported"）。
  const VOICE_WORKLET = `registerProcessor('pig-recorder', class extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
    process(inputs) {
      const ch = inputs[0][0];
      if (ch) for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
      }
      return true;
    }
  });`;
  const VOICE_WAV_RATE = 16000; // 语音识别够用，一分钟不到 2 MB
  // 采样片段拼起来，降到 16k、单声道、16 位的 WAV。
  function encodeWav(chunks, samples, rate) {
    const all = new Float32Array(samples);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.length; }
    const step = Math.max(1, rate / VOICE_WAV_RATE);
    const outRate = Math.round(rate / step);
    const n = Math.floor(samples / step);
    const view = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (pos, t) => { for (let i = 0; i < t.length; i++) view.setUint8(pos + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, outRate, true); view.setUint32(28, outRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    str(36, 'data'); view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      // 每个输出点取对应那一小段的平均，免得高频折回来变成杂音。
      const from = Math.floor(i * step), to = Math.max(from + 1, Math.floor((i + 1) * step));
      let sum = 0;
      for (let j = from; j < to; j++) sum += all[j];
      const v = Math.max(-1, Math.min(1, sum / (to - from)));
      view.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return new Blob([view], { type: 'audio/wav' });
  }
  const VOICE_MIC_ERRORS = {
    NotAllowedError: '麦克风没有权限。到浏览器设置里允许一下，或者直接打字。',
    NotFoundError: '没找到麦克风，可以直接打字。',
    NotReadableError: '麦克风正被别的应用占着，关掉它再试，或者直接打字。',
  };
  // ---- 按住说话 ----
  // 和微信一样：按住开始录，松手发送；手指滑到上面的「取消」再松手就不要了，滑回来还能接着发。
  // pointer：按着的那根手指（键盘按住空格时是 'key'），null = 没按。cancel：手指现在在取消区。
  const talk = { pointer: null, cancel: false, arcTop: 0, levels: [], shown: [], raf: 0, flash: 0 };
  const WAVE = { bars: 27, width: 2.5, gap: 3, height: 34 };
  function talkCaption() {
    const rec = voice.rec;
    $('#vcTalk .vt-cap').textContent = talk.cancel ? '松手 取消' : rec && rec.samples ? '松手 发送' : '正在打开麦克风…';
  }
  function setTalkCancel(on) {
    if (talk.cancel === on) return;
    talk.cancel = on;
    smooth120(420);
    $('#vcTalk').classList.toggle('cancel', on);
    talkCaption();
  }
  function showTalk() {
    clearTimeout(talk.flash);
    const layer = $('#vcTalk');
    // 手机上弧形铺满屏幕底部；宽屏上面板在中间，就和面板对齐。弧形的顶比按钮高一点，滑出去就是取消。
    const sheet = vcSheet().getBoundingClientRect();
    const wide = window.innerWidth >= 700;
    const box = wide ? sheet : { left: 0, width: window.innerWidth, bottom: window.innerHeight };
    talk.arcTop = $('#vcHoldBtn').getBoundingClientRect().top - 28;
    layer.classList.toggle('wide', wide);
    layer.style.setProperty('--x', box.left + 'px');
    layer.style.setProperty('--w', box.width + 'px');
    layer.style.setProperty('--b', window.innerHeight - box.bottom + 'px');
    layer.style.setProperty('--arc', box.bottom - talk.arcTop + 'px');
    talk.cancel = false;
    talk.levels = [];
    talk.shown = [];
    setTalkText('');
    talkCaption();
    layer.classList.remove('cancel', 'note');
    layer.classList.add('on');
    smooth120(420);
    cancelAnimationFrame(talk.raf);
    talk.raf = requestAnimationFrame(drawWave);
  }
  function setTalkText(text) {
    $('#vcTalk .vt-text').textContent = text;
    $('#vcTalk').classList.toggle('has-text', !!text);
  }
  // 淡出时保持松手那一刻的样子，下次按下再复原。
  function hideTalk() {
    clearTimeout(talk.flash);
    cancelAnimationFrame(talk.raf);
    talk.pointer = null;
    const layer = $('#vcTalk');
    if (!layer.classList.contains('on')) return;
    layer.classList.remove('on');
    smooth120(420);
  }
  // 松手之后闪一句话（说话时间太短），自己消失。
  function flashTalk(text) {
    const layer = $('#vcTalk');
    layer.classList.remove('cancel');
    layer.classList.add('note', 'on');
    setTalkText(text);
    talk.flash = setTimeout(hideTalk, 1000);
  }
  // 声波跟着声音大小动，最新的在中间，往两边散开。画在一张小画布上，每帧只重画这一块。
  function drawWave() {
    const cv = $('#vcTalk .vt-wave');
    const { bars, width, gap, height } = WAVE;
    const w = bars * (width + gap) - gap;
    const k = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * k)) {
      cv.width = Math.round(w * k); cv.height = Math.round(height * k);
      cv.style.width = w + 'px'; cv.style.height = height + 'px';
    }
    const g = cv.getContext('2d');
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, height);
    g.fillStyle = '#fff';
    const mid = (bars - 1) / 2;
    for (let d = 0; d <= mid; d++) {
      const want = Math.max(0.16, Math.min(1, Math.sqrt(talk.levels[d] || 0) * 2));
      const v = talk.shown[d] = (talk.shown[d] || 0.16) + (want - (talk.shown[d] || 0.16)) * 0.3;
      for (const i of d ? [mid - d, mid + d] : [mid]) g.fillRect(i * (width + gap), (1 - v) * height / 2, width, v * height);
    }
    talk.raf = requestAnimationFrame(drawWave);
  }
  function startHold(pointer) {
    if (voice.state !== 'idle') return;
    talk.pointer = pointer;
    showTalk();
    startVoiceListening();
  }
  function endHold() {
    talk.pointer = null;
    if (voice.state !== 'listening') return;
    if (talk.cancel) cancelVoiceListening();
    else endVoiceListening();
  }
  function setupHoldToTalk() {
    const btn = $('#vcHoldBtn');
    // 手指松开的消息偶尔会丢（系统弹窗盖上来）：又有新的第一根手指按下，说明之前那根早就不在了。
    document.addEventListener('pointerdown', (e) => {
      if (e.isPrimary && voice.state === 'listening') cancelVoiceListening();
    }, true);
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      startHold(e.pointerId);
    });
    btn.addEventListener('pointermove', (e) => {
      if (e.pointerId !== talk.pointer) return;
      // 进出的线错开一点，手指停在边上时不来回跳。
      setTalkCancel(e.clientY < talk.arcTop - (talk.cancel ? 0 : 10));
    });
    // pointercancel：被来电、系统手势打断，和松手一样处理，录到的不白费。
    for (const type of ['pointerup', 'pointercancel']) {
      btn.addEventListener(type, (e) => { if (e.pointerId === talk.pointer) endHold(); });
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden) endHold(); });
    // 长按别弹菜单、别选中旁边的字（iPhone 上要拦 touchstart 才管用）。
    btn.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    // 电脑上也可以按住空格或回车。
    const isKey = (e) => e.key === ' ' || e.key === 'Enter';
    btn.addEventListener('keydown', (e) => {
      if (!isKey(e)) return;
      e.preventDefault();
      if (!e.repeat) startHold('key');
    });
    btn.addEventListener('keyup', (e) => {
      if (!isKey(e)) return;
      e.preventDefault();
      if (talk.pointer === 'key') endHold();
    });
    btn.addEventListener('blur', () => { if (talk.pointer === 'key') endHold(); });
  }
  async function startVoiceListening() {
    if (voice.state === 'thinking') return;
    stopVoiceRec();
    voice.seq++;
    const rec = { stream: null, ctx: null, chunks: [], samples: 0, peak: 0, downAt: Date.now(), t0: 0 };
    voice.rec = rec;
    setVoiceState('listening');
    // 开麦克风会占住手机一会儿：先让浮层画出来，按下去马上有反应。
    await new Promise(r => requestAnimationFrame(() => setTimeout(r)));
    if (voice.rec !== rec) return;
    try {
      rec.ctx = new AudioContext();
      // 录音模块和麦克风一起准备，按下去到真正开始录能快一点。
      const url = URL.createObjectURL(new Blob([VOICE_WORKLET], { type: 'text/javascript' }));
      const loaded = rec.ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      loaded.catch(() => {}); // 错误在下面 await 时处理
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // 麦克风还没开手就松了、或者弹层关了：刚拿到的麦克风马上放掉。
      if (voice.rec !== rec) { stream.getTracks().forEach(t => t.stop()); voice.micOk = true; return; }
      rec.stream = stream;
      // 头一次等了很久，多半是在问权限：手早就去点「允许」了，别当成还按着。
      const asked = !voice.micOk && Date.now() - rec.downAt > 1000;
      voice.micOk = true;
      if (asked) { cancelVoiceListening(); flashTalk('麦克风好了，再按住说一次'); return; }
      await loaded;
      if (voice.rec !== rec) return;
      const node = new AudioWorkletNode(rec.ctx, 'pig-recorder', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
      let level = 0, n = 0;
      node.port.onmessage = (e) => {
        if (voice.rec !== rec) return;
        rec.chunks.push(e.data);
        rec.samples += e.data.length;
        if (rec.chunks.length === 1) talkCaption();
        let sum = 0;
        for (const v of e.data) { sum += v * v; if (Math.abs(v) > rec.peak) rec.peak = Math.abs(v); }
        level = Math.max(level, Math.sqrt(sum / e.data.length));
        if (++n % 3) return; // 大约每 60 毫秒动一下
        talk.levels.unshift(level);
        talk.levels.length = Math.min(talk.levels.length, WAVE.bars);
        level = 0;
      };
      rec.ctx.createMediaStreamSource(stream).connect(node);
      // 被来电之类打断：把已经录到的拿去转。
      stream.getAudioTracks()[0].onended = () => { if (voice.rec === rec) endHold(); };
      // 按下不算「点击」，Safari 要等麦克风开着才让它跑，所以放在最后。
      rec.ctx.resume().catch(() => {});
    } catch (e) {
      if (voice.rec !== rec) return;
      stopVoiceRec();
      setVoiceState('idle');
      pigNotice(VOICE_MIC_ERRORS[e.name] || ('麦克风打不开：' + (e.message || e)));
      return;
    }
    rec.t0 = Date.now();
    voice.tick = setInterval(() => {
      const left = Math.ceil(VOICE_MAX_SECONDS - (Date.now() - rec.t0) / 1000);
      if (left <= 0) { endHold(); return; }
      if (left <= 10) setTalkText(`还可以说 ${left} 秒`);
    }, 250);
  }
  // 松手：停下录音，接着转文字。
  function endVoiceListening() {
    const rec = voice.rec;
    if (rec && rec.t0) { finishVoiceRec(rec); return; }
    const quick = !rec || Date.now() - rec.downAt < 1000;
    cancelVoiceListening();
    flashTalk(quick ? '说话时间太短' : '麦克风还没准备好，再按一次');
  }
  function cancelVoiceListening() {
    voice.seq++;
    stopVoiceRec();
    setVoiceState('idle');
  }
  function finishVoiceRec(rec) {
    const rate = rec.ctx.sampleRate;
    stopVoiceRec();
    setVoiceState('idle');
    // 按住说了半天却一点声音都没收到：是麦克风没给声音，不是没说清楚。
    if (Date.now() - rec.t0 > 1500 && rec.peak === 0) {
      pigNotice('麦克风没有声音传过来。再按住说一次试试，还不行就刷新网页。');
      return;
    }
    if (rec.samples < rate * VOICE_MIN_SECONDS) { flashTalk('说话时间太短'); return; }
    transcribeAndSend(encodeWav(rec.chunks, rec.samples, rate));
  }
  // 录音转成字，当成你说的那句发给小猪。键盘那边打了一半的字不动，和微信一样。
  async function transcribeAndSend(wav) {
    const seq = ++voice.seq;
    const row = addMsg('me');
    setVoiceState('thinking');
    setVoiceHint('正在转成文字…');
    const form = new FormData();
    form.append('audio', wav, 'speech.wav');
    fridgeItems.slice(0, 30).forEach(it => form.append('keywords', String(it.name || '')));
    let text = '', err = null;
    try { text = await requestTranscript(form); } catch (e) { err = e; }
    if (seq !== voice.seq) return;
    setVoiceState('idle');
    setVoiceHint(voiceIdleHint());
    const fail = (msg, retry) => scrollChat({ change: () => { row.remove(); pigNotice(msg, retry); } });
    if (err) fail(err.message || String(err), () => transcribeAndSend(wav));
    else if (!text.replace(/[。.！!？?，,\s]/g, '')) fail('没听清，再说一次？');
    else sendToPig(text, true, row); // 字直接填进正在等的那个气泡，不拆了重来
  }
  async function requestTranscript(form) {
    const data = await invokeVoiceFn('transcribe', form, '语音转文字失败');
    return data && typeof data.text === 'string' ? data.text.trim() : '';
  }
  // ---- 小猪（pig-agent）----
  // 发给小猪的数据。记录和冰箱各编一套短编号（e1、f1…），小猪回操作时用编号指哪一条；
  // refs 记下编号对应的真实 id，回来后按它找，对不上的操作直接丢掉。
  function pigRequestBody(text, images) {
    const d = new Date();
    const refs = { entries: {}, fridge: {} };
    const entries = todayEntries.slice(0, 40).reverse().map((e, i) => {
      const ref = 'e' + (i + 1);
      refs.entries[ref] = e.id;
      return { ref, time: formatTime(e.created_at), name: String(e.name || ''), calories: Math.round(Number(e.calories) || 0) };
    });
    const fridge = fridgeItems.slice(0, 60).map((it, i) => {
      const ref = 'f' + (i + 1);
      refs.fridge[ref] = it.id;
      const vol = volumeInfo(it);
      return {
        ref, name: String(it.name || ''), kcal: Number(it.kcal) || 0, basis: it.basis,
        expiry: it.expiry_date || null, total: vol ? vol.total : null, used: vol ? vol.used : null,
      };
    });
    // 最近 14 天里有记录的那些天，旧的在前。消耗 = BMR + 当天运动量，和统计页同一个口径。
    const days = [];
    for (let i = 14; i >= 1; i--) {
      const date = daysAgoStr(i);
      const eaten = historyData[date] || 0;
      if (eaten <= 0) continue;
      const ex = historyExercise[date] != null ? historyExercise[date] : (profile ? profile.exercise : 0);
      days.push({
        date, eaten: Math.round(eaten), burn: profile ? Math.round(profile.bmr + ex) : null, cheat: cheatDays.has(date),
        foods: (historyFoods[date] || []).slice(0, 15).map(f => ({ name: String(f.name || ''), calories: Math.round(f.calories || 0) })),
      });
    }
    const target = Math.round(targetIntake());
    return {
      refs,
      body: {
        text,
        images: images || [],
        now: `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`,
        date: currentDate || todayStr(),
        weekday: '周' + '日一二三四五六'[d.getDay()],
        target: target > 0 ? target : null,
        eaten: Math.round(entriesTotal(todayEntries)),
        cheat: cheatDays.has(currentDate || todayStr()),
        entries, fridge, days,
        dialog: voice.dialog.slice(-8),
      },
    };
  }
  // 调边缘函数，失败时抛出能直接给用户看的错误。fallback：函数没说原因时用的那句。
  async function invokeVoiceFn(name, body, fallback) {
    let res;
    try {
      res = await sb.functions.invoke(name, { body });
    } catch (e) {
      throw new Error('网络异常：' + (e.message || e));
    }
    const { data, error } = res;
    if (error) {
      // 边缘函数回了非 2xx：把响应体里的 error / detail 读出来。
      let msg = error.message || fallback;
      let detail = '';
      try {
        const ctx = error.context;
        if (ctx && typeof ctx.json === 'function') {
          const b = await ctx.json();
          if (b && b.error) msg = b.error;
          if (b && b.detail) detail = b.detail;
        }
      } catch (_) {}
      console.error(name + ' failed:', msg, detail);
      throw new Error(detail ? `${msg}\n${detail}` : msg);
    }
    return data;
  }
  async function requestPigAgent(body) {
    const data = await invokeVoiceFn('pig-agent', body, '小猪没回应');
    if (!data || typeof data !== 'object') throw new Error('小猪返回格式异常');
    return {
      say: typeof data.say === 'string' ? data.say.trim() : '',
      detail: typeof data.detail === 'string' ? data.detail.trim() : '',
      actions: Array.isArray(data.actions) ? data.actions : [],
    };
  }
  // 把小猪回的操作（用短编号）换成能直接执行的：找到真实的那条记录 / 冰箱条目，找不到的丢掉，
  // 改了等于没改的也丢掉。kind：add / update / delete 是今天的记录，fridge_* 是冰箱。
  function resolvePigActions(raw, refs) {
    const out = [];
    const str = v => (typeof v === 'string' ? v.trim() : '');
    for (const a of raw) {
      if (!a || typeof a !== 'object') continue;
      if (a.type === 'add_entry') {
        const item = a.fridge_ref ? fridgeItems.find(it => it.id === refs.fridge[a.fridge_ref]) : null;
        const amount = Number(a.amount);
        if (item && isFinite(amount) && amount > 0) {
          const per = item.basis === 'per_serving';
          const kcal = per ? amount * Number(item.kcal) : (amount / 100) * Number(item.kcal);
          out.push({ kind: 'add', name: item.name, calories: round1(kcal), fridgeId: item.id, amount: round1(amount),
            note: `冰箱 · ${round1(amount)}${per ? ' 份' : 'g'}` });
          continue;
        }
        const name = str(a.name), calories = Number(a.calories);
        if (!name || a.calories == null || !isFinite(calories) || calories < 0) continue;
        out.push({ kind: 'add', name, calories: round1(calories), estimated: a.estimated !== false });
      } else if (a.type === 'update_entry' || a.type === 'delete_entry') {
        const entry = todayEntries.find(e => e.id === refs.entries[a.ref]);
        if (!entry) continue;
        if (a.type === 'delete_entry') { out.push({ kind: 'delete', entry }); continue; }
        const patch = {};
        const name = str(a.name);
        if (name && name !== entry.name) patch.name = name;
        if (a.calories != null && isFinite(Number(a.calories)) && Number(a.calories) >= 0
          && round1(Number(a.calories)) !== round1(entry.calories)) patch.calories = round1(Number(a.calories));
        if (Object.keys(patch).length) out.push({ kind: 'update', entry, patch });
      } else if (a.type === 'add_fridge') {
        const name = str(a.name), kcal = Number(a.kcal);
        if (!name || !isFinite(kcal) || kcal <= 0) continue;
        out.push({ kind: 'fridge_add', name, kcal: round1(kcal),
          basis: a.basis === 'per_100g' ? 'per_100g' : 'per_serving',
          expiry: /^\d{4}-\d{2}-\d{2}$/.test(str(a.expiry)) ? a.expiry : null });
      } else if (a.type === 'update_fridge' || a.type === 'delete_fridge') {
        const item = fridgeItems.find(it => it.id === refs.fridge[a.ref]);
        if (!item) continue;
        if (a.type === 'delete_fridge') { out.push({ kind: 'fridge_delete', item }); continue; }
        const patch = {};
        const name = str(a.name);
        if (name && name !== item.name) patch.name = name;
        if (a.kcal != null && isFinite(Number(a.kcal)) && Number(a.kcal) > 0
          && round1(Number(a.kcal)) !== round1(item.kcal)) patch.kcal = round1(Number(a.kcal));
        if ((a.basis === 'per_100g' || a.basis === 'per_serving') && a.basis !== item.basis) {
          patch.basis = a.basis;
          patch.volume_used_ml = 0; // 计量方式变了，旧的已用量单位对不上（和冰箱编辑表单同一条规则）
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(str(a.expiry)) && a.expiry !== item.expiry_date) patch.expiry_date = a.expiry;
        if (Object.keys(patch).length) out.push({ kind: 'fridge_update', item, patch });
      }
    }
    return out;
  }
  const isVoiceAdd = it => it.kind === 'add';
  // 操作列成一张清单：记的、改的（原来 → 现在）、删的（划掉）、冰箱的。全是记吃的、又不止一条时带合计。
  function voiceItemsCard(items) {
    const card = el('div', 'ai-result');
    const ul = el('ul', 'ai-items vc-items');
    card.appendChild(ul);
    const basisText = b => (b === 'per_serving' ? '每份' : '每 100g');
    items.forEach((it, i) => {
      let cls = 'direct', ico = 'flame', title = '', note = '', kcal = null, old = null;
      if (it.kind === 'add') {
        title = it.name; kcal = it.calories; note = it.note || '';
        if (it.fridgeId) { cls = 'fridge'; ico = 'fridge'; } else if (it.estimated) { cls = 'ai'; ico = 'sparkles'; }
      } else if (it.kind === 'update') {
        cls = 'edit'; ico = 'pencil';
        title = it.patch.name || it.entry.name;
        if (it.patch.name) note = `原来叫「${it.entry.name}」`;
        kcal = it.patch.calories != null ? it.patch.calories : it.entry.calories;
        if (it.patch.calories != null) old = it.entry.calories;
      } else if (it.kind === 'delete') {
        cls = 'del'; ico = 'trash'; title = it.entry.name; kcal = it.entry.calories; note = '删掉这条记录';
      } else if (it.kind === 'fridge_add') {
        cls = 'fridge'; ico = 'fridge'; title = it.name; kcal = it.kcal;
        note = `放进冰箱 · ${basisText(it.basis)}` + (it.expiry ? ` · ${it.expiry} 到期` : '');
      } else if (it.kind === 'fridge_update') {
        cls = 'edit'; ico = 'pencil';
        const p = it.patch;
        title = p.name || it.item.name;
        kcal = p.kcal != null ? p.kcal : it.item.kcal;
        if (p.kcal != null) old = it.item.kcal;
        const bits = ['冰箱 · ' + basisText(p.basis || it.item.basis)];
        if (p.name) bits.push(`原来叫「${it.item.name}」`);
        if (p.expiry_date) bits.push(`${p.expiry_date} 到期`);
        note = bits.join(' · ');
      } else if (it.kind === 'fridge_delete') {
        cls = 'del'; ico = 'trash'; title = it.item.name; kcal = it.item.kcal;
        note = `从冰箱删掉 · ${basisText(it.item.basis)}`;
      }
      const li = document.createElement('li');
      if (cls === 'del') li.classList.add('del');
      const lead = document.createElement('span');
      lead.className = 'lead ' + cls;
      lead.appendChild(icon(ico));
      const name = document.createElement('span');
      name.className = 'name';
      const t = document.createElement('span');
      t.textContent = title;
      name.appendChild(t);
      if (note) { const sm = document.createElement('small'); sm.textContent = note; name.appendChild(sm); }
      const k = document.createElement('span');
      k.className = 'kcal';
      if (old != null) { const d = document.createElement('del'); d.textContent = fmt(old); k.appendChild(d); }
      k.appendChild(document.createTextNode(fmt(kcal)));
      li.appendChild(lead);
      li.appendChild(name);
      li.appendChild(k);
      ul.appendChild(li);
    });
    if (items.length >= 2 && items.every(isVoiceAdd)) {
      const total = el('div', 'ai-total');
      total.append(el('span', '', '合计'), el('span', 'num', `${fmt(items.reduce((sum, it) => sum + Number(it.calories), 0))} 大卡`));
      card.appendChild(total);
    }
    return card;
  }
  // 一条操作写成一句话，记进对话上下文里（小猪下一句要知道自己上一句打算干什么）。
  function describeVoiceItem(it) {
    if (it.kind === 'add') return `记「${it.name}」${fmt(it.calories)} 大卡`;
    if (it.kind === 'update') return `把「${it.entry.name}」改成${it.patch.name ? `「${it.patch.name}」` : ''}${it.patch.calories != null ? ` ${fmt(it.patch.calories)} 大卡` : ''}`;
    if (it.kind === 'delete') return `删掉「${it.entry.name}」`;
    if (it.kind === 'fridge_add') return `把「${it.name}」放进冰箱`;
    if (it.kind === 'fridge_update') return `改冰箱里的「${it.item.name}」`;
    return `从冰箱删掉「${it.item.name}」`;
  }
  // 清单下面那一排：左边一句状态，右边按钮。buttons: [[文字, 类名, 点了做什么]]
  function voiceFoot(status, buttons) {
    const foot = el('div', 'vc-foot');
    if (status) foot.appendChild(el('span', 'vc-status', status));
    for (const [label, cls, onClick] of buttons || []) {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', onClick);
      foot.appendChild(b);
    }
    return foot;
  }
  const setFoot = (row, foot) => scrollChat({ keep: true, change: () => row.querySelector('.vc-foot').replaceWith(foot) });
  const lockFoot = (row, on) => row.querySelectorAll('.vc-foot button').forEach(b => { b.disabled = on; });

  // 等确认的清单：点了确定才执行；接着说别的就作废。
  function showVoicePlan(row, items, say) {
    voice.plan = row;
    fillMsg(row, say || '这样改，对吗？', voiceItemsCard(items), voiceFoot('', [
      ['不用了', 'tinted-btn', () => dropVoicePlan()],
      ['确定', 'primary-btn', () => runVoicePlan(row, items)],
    ]));
  }
  function dropVoicePlan() {
    if (!voice.plan) return;
    setFoot(voice.plan, voiceFoot('没有执行'));
    voice.plan = null;
    voice.dialog.push({ role: 'user', text: '（没有点确定，刚才打算的没执行）' });
  }
  async function runVoicePlan(row, items) {
    if (voice.plan !== row || voice.state === 'thinking') return;
    voice.plan = null;
    lockFoot(row, true);
    const { done, added } = await applyVoiceItems(items);
    if (done === 0) { voice.plan = row; lockFoot(row, false); return; } // 失败的提示写库函数已经弹过
    renderToday();
    renderFridge();
    if ($('#voiceSheet').classList.contains('hidden')) showLastEntriesToast(added);
    setFoot(row, voiceFoot(done < items.length ? `做完了 ${done} 项，另外 ${items.length - done} 项没成` : '✓ 搞定啦'));
    voice.dialog.push({ role: 'user', text: '（点了确定，已经执行）' });
    hopPig(row);
  }
  // 只是记吃的：不用确认，直接写进今天，再把记了什么列出来，旁边一个「撤销」。
  async function recordVoiceAdds(row, items, say) {
    const { added } = await applyVoiceItems(items);
    if (!added.length) { showVoicePlan(row, items, '没记上，再点一次确定试试？'); return false; }
    renderToday();
    renderFridge();
    // 写库的时候弹层关了：用底部的提示条告诉他记好了。
    if ($('#voiceSheet').classList.contains('hidden')) showLastEntriesToast(added);
    const status = added.length < items.length ? `记了 ${added.length} 项，另外 ${items.length - added.length} 项没成` : '✓ 已记进今天';
    fillMsg(row, say || '记好啦', voiceItemsCard(items), voiceFoot(status, [
      ['撤销', 'tinted-btn', () => undoVoiceAdds(row, added)],
    ]));
    hopPig(row);
    return true;
  }
  async function undoVoiceAdds(row, added) {
    lockFoot(row, true);
    for (const e of added) if (todayEntries.some(t => t.id === e.id)) await removeEntry(e.id);
    // 删除失败的提示 removeEntry 已经弹过，按钮留着可以再点。
    if (added.some(e => todayEntries.some(t => t.id === e.id))) { lockFoot(row, false); return; }
    row.classList.add('undone');
    setFoot(row, voiceFoot('已撤销'));
    voice.dialog.push({ role: 'user', text: `（撤销了：${added.map(e => e.name).join('、')}）` });
  }
  function hopPig(row) {
    row.querySelector('.vc-pig').classList.add('hop');
  }
  // 把这句话和选好的图一起发出去。keepDraft：输入框里打了一半的字留着（发语音时）。
  // row：已经在对话里等着的那条（语音转字时先占的位置）。
  function sendToPig(text, keepDraft, row) {
    if (voice.state === 'thinking') return;
    text = String(text || '').trim().slice(0, 300);
    const images = voice.images.map(i => i.dataUrl);
    if (!text && !images.length) return;
    let pics = null;
    if (images.length) {
      pics = el('div', 'vc-pics');
      images.forEach(src => { const im = el('img'); im.src = src; im.alt = '发给小猪的图片'; pics.appendChild(im); });
    }
    // 我的话、清空输入框、小猪的小点一起出来，只滑一次；分开滑会互相打断。
    scrollChat({ change: () => {
      dropVoicePlan();
      fillMsg(row || addMsg('me'), pics, text);
      voice.images = [];
      renderVoiceThumbs();
      if (!keepDraft) setVoiceText('');
      askPig(text, images);
    } });
  }
  async function askPig(text, images) {
    const seq = ++voice.seq;
    const uid = session && session.user ? session.user.id : '';
    const row = addMsg('pig');
    setVoiceState('thinking');
    setVoiceHint(images.length ? '小猪在看图…' : '小猪在想…');
    const finish = () => { setVoiceState('idle'); setVoiceHint(voiceIdleHint()); };
    const { refs, body } = pigRequestBody(text, images);
    let r;
    try {
      r = await requestPigAgent(body);
    } catch (e) {
      if (seq !== voice.seq) return;
      scrollChat({ change: () => {
        row.remove();
        finish();
        pigNotice(e.message || String(e), () => askPig(text, images));
      } });
      return;
    }
    // 等的时候换了天或换了账号：这句话不算数了，绝不能记到别人名下。
    if (seq !== voice.seq || !session || session.user.id !== uid) return;
    const items = resolvePigActions(r.actions, refs);
    const autoAdd = items.length > 0 && items.every(isVoiceAdd);
    // 小猪想动的那几条一条都对不上（编号是错的，或者改了等于没改）：别把它那句「要不要这么办」原样放出来。
    if (r.actions.length && !items.length) { r.say = '我没找到你说的那一条，再说清楚一点？'; r.detail = ''; }
    let recorded = false;
    if (autoAdd) recorded = await recordVoiceAdds(row, items, r.say);
    else if (items.length) showVoicePlan(row, items, r.say);
    else fillMsg(row, r.say || (r.detail ? '' : '我没太听懂，换个说法试试？'), longBubble(r.detail));
    if (seq !== voice.seq) return;
    voice.dialog.push({ role: 'user', text: images.length ? `${text ? text + ' ' : ''}（发了 ${images.length} 张图）` : text });
    voice.dialog.push({ role: 'pig', text: [r.say, r.detail, items.length ? (recorded ? '（已记下：' : '（打算：') + items.map(describeVoiceItem).join('；') + '）' : ''].filter(Boolean).join(' ') });
    finish();
  }
  // 从冰箱里吃：热量按冰箱那一项现在的数字算；开了余量追踪的顺手把进度加上（和首页「从冰箱选择」同一套算法）。
  async function addEntryFromFridge(fridgeId, amount) {
    const item = fridgeItems.find(it => it.id === fridgeId);
    if (!item) return null;
    const per = item.basis === 'per_serving';
    const kcal = per ? amount * Number(item.kcal) : (amount / 100) * Number(item.kcal);
    const detail = per
      ? `${round1(amount)} 份 × ${round1(item.kcal)} 大卡/份 · 来自冰箱`
      : `${round1(amount)}g × ${round1(item.kcal)} 大卡/100g · 来自冰箱`;
    const payload = { name: item.name, calories: round1(kcal), mode: 'quantity', detail };
    const vol = volumeInfo(item);
    if (vol) { payload.fridge_item_id = item.id; payload.amount_ml = round1(amount); }
    const entry = await addEntry(payload);
    if (entry && vol) {
      let newUsed = round1(vol.used + round1(amount));
      if (newUsed >= vol.total) newUsed = round1(newUsed % vol.total);
      await updateFridgeItem(item.id, { volume_used_ml: newUsed });
    }
    return entry;
  }
  // 点了确定：把清单里的操作挨个执行。返回 { done, added }：成功了几条、新记下的记录。
  // 失败的那条由各自的写库函数弹提示，这里接着做后面的。
  async function applyVoiceItems(items) {
    let done = 0;
    const added = [];
    const plain = items.filter(it => it.kind === 'add' && !it.fridgeId);
    if (plain.length) {
      const rows = await addEntries(plain.map(it => ({
        name: it.name,
        calories: it.calories,
        mode: it.estimated ? 'ai' : 'direct',
        detail: it.estimated ? 'AI 估算' : `${round1(it.calories)} 大卡`,
      })));
      if (rows && rows.length) { added.push(...rows); done += rows.length; }
    }
    for (const it of items) {
      if (it.kind === 'add' && it.fridgeId) {
        const e = await addEntryFromFridge(it.fridgeId, it.amount);
        if (e) { added.push(e); done++; }
      } else if (it.kind === 'update') {
        if (await updateEntryFields(it.entry.id, { ...it.patch })) done++;
      } else if (it.kind === 'delete') {
        await removeEntry(it.entry.id); // 开了余量追踪的会顺手把冰箱进度退回去
        if (!todayEntries.some(e => e.id === it.entry.id)) done++;
      } else if (it.kind === 'fridge_add') {
        if (await addFridgeItem({ name: it.name, kcal: it.kcal, basis: it.basis, expiry_date: it.expiry, volume_total_ml: null })) done++;
      } else if (it.kind === 'fridge_update') {
        if (await updateFridgeItem(it.item.id, { ...it.patch })) done++;
      } else if (it.kind === 'fridge_delete') {
        await removeFridgeItem(it.item.id);
        if (!fridgeItems.some(f => f.id === it.item.id)) done++;
      }
    }
    return { done, added };
  }

  function updateQuantityPreview() {
    const amount = parseFloat($('#q_amount').value);
    const per100 = parseFloat($('#q_per100').value);
    const unit = $('#q_unit').value;
    const energyUnit = $('#q_energy_unit').value;
    $('#q_per_unit').textContent = unit === 'ml' ? '毫升' : '克';
    if (isFinite(amount) && isFinite(per100) && amount > 0 && per100 >= 0) {
      const per100Kcal = energyUnit === 'kj' ? per100 * KJ_TO_KCAL : per100;
      const kcal = (amount / 100) * per100Kcal;
      $('#q_preview').textContent = `≈ ${round1(kcal)} 大卡`;
    } else {
      $('#q_preview').textContent = '≈ 0 大卡';
    }
  }
  function updateFridgePreview() {
    const item = getSelectedFridgeItem();
    const amount = getFridgeAmount();
    if (item && isFinite(amount) && amount > 0) {
      const k = Number(item.kcal);
      const kcal = item.basis === 'per_serving' ? amount * k : (amount / 100) * k;
      $('#fridge_preview').textContent = `≈ ${round1(kcal)} 大卡`;
    } else {
      $('#fridge_preview').textContent = '≈ 0 大卡';
    }
  }

  // 只有两三个选项的下拉框（千焦/大卡、克/毫升、每份/每 100 克）换成小分段按钮。
  // 原因：手机上输完数字、键盘还开着时去点下拉框，输入框失焦、键盘收起，可视区域突然变高，
  // 贴底的冰箱弹层跟着往下掉，系统菜单又按旧位置弹出，看起来就是「跳一下」。
  // 分段按钮按下时 preventDefault 掉 mousedown，焦点留在输入框，键盘不动，布局也不动。
  // <select> 留着当数据源（视觉隐藏），读写 .value 的老代码都不用改；
  // 代码里直接改 .value 不会触发 change，改完要调一次 syncSegSelect。
  function segSelect(sel) {
    const seg = document.createElement('div');
    seg.className = 'segmented mini';
    seg.style.setProperty('--n', sel.options.length);
    seg.setAttribute('role', 'group');
    const name = sel.getAttribute('aria-label');
    if (name) seg.setAttribute('aria-label', name);
    for (const opt of Array.from(sel.options)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg';
      b.textContent = opt.textContent;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        if (sel.value === opt.value) return;
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      seg.appendChild(b);
    }
    sel.classList.add('sr-only');
    sel.tabIndex = -1;
    sel.after(seg);
    sel._seg = seg;
    sel.addEventListener('change', () => syncSegSelect(sel));
    syncSegSelect(sel);
  }
  function syncSegSelect(sel) {
    const seg = sel._seg;
    if (!seg) return;
    const i = sel.selectedIndex;
    seg.style.setProperty('--i', i);
    Array.from(seg.children).forEach((b, j) => {
      b.classList.toggle('active', j === i);
      b.setAttribute('aria-pressed', j === i ? 'true' : 'false');
    });
  }

  // 底部标签栏和分段控件可以按住拖：滑块跟着手指走，松手落在哪一格就选哪一格（iOS 的行为）。
  // 横向移动超过 6px 才算拖，否则照常是点击。选中仍然走按钮自己的 click，
  // 所以切页、改 select 值等逻辑都不用重写；拖完之后浏览器补发的那次 click 要吞掉。
  // varName 是这个控件滑块位置用的 CSS 变量（标签栏 --ti，分段控件 --i）。
  function makeDraggable(bar, varName) {
    const items = () => Array.from(bar.children).filter(el => el.tagName === 'BUTTON');
    const activeIndex = () => items().findIndex(b => b.classList.contains('active'));
    let drag = null;
    let swallowClick = false;
    function posAt(x) {
      const its = items();
      const first = its[0].getBoundingClientRect();
      const last = its[its.length - 1].getBoundingClientRect();
      const w = (last.right - first.left) / its.length;
      const p = (x - first.left - w / 2) / w;
      return Math.max(0, Math.min(its.length - 1, p));
    }
    function markOver(i) {
      items().forEach((b, j) => b.classList.toggle('drag-over', j === i));
    }
    function end(commit) {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.moving) return;
      const its = items();
      const idx = Math.round(d.pos);
      bar.classList.remove('dragging');
      markOver(-1);
      bar.getBoundingClientRect(); // 先让「去掉 dragging」生效，滑块才会从手指位置弹回格子
      bar.style.setProperty(varName, d.from);
      if (commit && idx !== d.from && its[idx]) its[idx].click();
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
    }
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !items().length) return;
      drag = { id: e.pointerId, x0: e.clientX, from: Math.max(0, activeIndex()), pos: 0, moving: false };
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moving) {
        if (Math.abs(e.clientX - drag.x0) < 6) return;
        drag.moving = true;
        bar.classList.add('dragging');
        try { bar.setPointerCapture(e.pointerId); } catch (_) {}
      }
      drag.pos = posAt(e.clientX);
      bar.style.setProperty(varName, drag.pos);
      markOver(Math.round(drag.pos));
    });
    bar.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) end(true); });
    bar.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.id) end(false); });
    bar.addEventListener('click', (e) => {
      if (swallowClick && e.isTrusted) { e.stopPropagation(); e.preventDefault(); }
    }, true);
  }

  // ---------- Setup events ----------
  // 分段控件的滑块：--i 是选中项的下标，CSS 负责动画。
  function moveSegThumb(btn) {
    const seg = btn.parentElement;
    seg.style.setProperty('--i', Array.prototype.indexOf.call(seg.children, btn));
  }
  function switchTab(name) {
    const target = $('#tab-' + name);
    if (!target) return;
    const tabs = Array.from($$('.tab'));
    tabs.forEach((x, i) => {
      const on = x.dataset.tab === name;
      x.classList.toggle('active', on);
      if (on) $('.tabbar').style.setProperty('--ti', i);
    });
    $$('.tab-panel').forEach(x => x.classList.toggle('active', x === target));
    document.body.dataset.tab = name;
    window.scrollTo(0, 0);
    if (name === 'stats') renderStats();
  }
  function setupEvents() {
    ['f_unit', 'f_basis', 'd_unit', 'q_unit', 'q_energy_unit'].forEach(id => segSelect($('#' + id)));
    makeDraggable($('.tabbar'), '--ti');
    $$('.segmented').forEach(seg => makeDraggable(seg, '--i'));
    $('#loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      handleLogin();
    });
    // 密码只允许数字。手机靠 inputmode=numeric 直接出数字键盘，
    // 桌面用户还能从硬键盘敲字母，这里 JS 兜底把非数字字符剔掉。
    $('#loginPassword').addEventListener('input', (e) => {
      const cleaned = e.target.value.replace(/\D/g, '');
      if (cleaned !== e.target.value) e.target.value = cleaned;
    });
    $$('#loginSeg .seg').forEach(b => {
      b.addEventListener('click', () => {
        $('#loginUser').value = b.dataset.user;
        syncLoginSeg();
        $('#loginPassword').focus();
      });
    });
    $('#loginUser').addEventListener('change', syncLoginSeg);
    $('#accountBtn').addEventListener('click', () => switchTab('settings'));
    $('#goalBanner').addEventListener('click', () => {
      if ($('#goalBanner').classList.contains('empty')) switchTab('settings');
    });
    $('#settingsLogoutBtn').addEventListener('click', handleLogout);
    $('#cheatToggleBtn').addEventListener('click', handleToggleCheat);
    setupDayDetailEvents();
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#dayDetailOverlay').classList.contains('hidden')) closeDayDetail();
      else if (!$('#entrySheet').classList.contains('hidden')) closeEntryEdit();
      else if (!$('#fridgeSheet').classList.contains('hidden')) closeFridgeSheet();
      else if (!$('#voiceSheet').classList.contains('hidden')) closeVoice();
    });

    $$('.tab').forEach(t => {
      t.addEventListener('click', () => switchTab(t.dataset.tab));
    });
    // 大标题滚出视野后，顶栏显示小标题 + 玻璃底（iOS 导航栏的行为）。
    let scrolled = false;
    window.addEventListener('scroll', () => {
      const s = window.scrollY > 36;
      if (s !== scrolled) { scrolled = s; document.body.classList.toggle('scrolled', s); }
    }, { passive: true });
    $$('.mode-btn').forEach(b => {
      b.addEventListener('click', () => {
        $$('.mode-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        moveSegThumb(b);
        inputMode = b.dataset.mode;
        $('#mode-fridge').classList.toggle('hidden', inputMode !== 'fridge');
        $('#mode-direct').classList.toggle('hidden', inputMode !== 'direct');
        $('#mode-quantity').classList.toggle('hidden', inputMode !== 'quantity');
      });
    });
    $$('.range-btn').forEach(b => {
      b.addEventListener('click', () => {
        $$('.range-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        moveSegThumb(b);
        statsRange = b.dataset.range;
        renderStats();
      });
    });
    $('#addDirectBtn').addEventListener('click', handleAddDirect);
    $('#addQuantityBtn').addEventListener('click', handleAddQuantity);
    $('#addFridgeEntryBtn').addEventListener('click', handleAddFromFridge);
    // 输入框里按回车 = 点「添加」。走 btn.click()：添加中按钮是 disabled，不会重复提交。
    // 忽略输入法选词的回车（Safari 上 isComposing 已是 false，靠 keyCode 229）和按住不放的连发。
    [['#mode-fridge', '#addFridgeEntryBtn'], ['#mode-direct', '#addDirectBtn'], ['#mode-quantity', '#addQuantityBtn']].forEach(([panel, btn]) => {
      $(panel).addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!e.repeat) $(btn).click();
      });
    });
    ['q_amount', 'q_per100', 'q_unit', 'q_energy_unit'].forEach(id => {
      $('#' + id).addEventListener('input', updateQuantityPreview);
      $('#' + id).addEventListener('change', updateQuantityPreview);
    });
    $('#q_fridge_item').addEventListener('change', () => {
      updateFridgePickerInfo();
      updateFridgePreview();
    });
    $('#q_fridge_amount').addEventListener('input', updateFridgePreview);

    $('#addFridgeBtn').addEventListener('click', handleAddOrSaveFridge);
    $('#cancelFridgeEditBtn').addEventListener('click', closeFridgeSheet);
    $('#fridgeAddOpenBtn').addEventListener('click', () => {
      resetFridgeForm();
      openSheet('#fridgeSheet');
    });
    $('#fridgeSheet').addEventListener('click', (e) => {
      if (e.target === $('#fridgeSheet')) closeFridgeSheet();
    });
    $('#f_basis').addEventListener('change', updateVolumeFieldVisibility);
    for (const p of [fridgeAi]) {
      p.el.estimateBtn.addEventListener('click', () => handleEstimateAi(p));
      p.el.description.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); handleEstimateAi(p); }
      });
      p.el.description.addEventListener('input', () => {
        // 描述变了就清掉旧估算，避免误添加
        if (p.estimate) resetAiPanel(p);
      });
      p.el.pick.addEventListener('click', () => p.el.file.click());
      p.el.file.addEventListener('change', (e) => {
        addAiImageFiles(p, e.target.files);
        e.target.value = '';
      });
      p.el.paste.addEventListener('click', () => handleAiPasteImageBtn(p));
    }
    // 语音记录
    // 手指一碰到就弹，和标签栏一样，不等抬起来（等抬手要白等约 0.1 秒）。抬手时拦掉 click，
    // 不然会点到已经滑到手指底下的按钮。鼠标、键盘和旁白还是走 click。
    const fab = $('#voiceOpenBtn');
    fab.addEventListener('touchstart', (e) => { if (!fab.disabled && e.touches.length === 1) openVoice(); }, { passive: true });
    fab.addEventListener('touchend', (e) => { if (!fab.disabled && e.cancelable) e.preventDefault(); });
    fab.addEventListener('click', openVoice);
    $('#voiceCloseBtn').addEventListener('click', closeVoice);
    // 按下和松开都在空白处才算点空白：从按钮上按住、滑到外面松手的不算。
    let downOn = null;
    $('#voiceSheet').addEventListener('pointerdown', (e) => { downOn = e.target; });
    $('#voiceSheet').addEventListener('click', (e) => {
      if (e.target === $('#voiceSheet') && downOn === e.target) closeVoice();
    });
    onQuickTap($('#vcModeBtn'), toggleVoiceMode);
    $('#vcSendPicsBtn').addEventListener('click', () => sendToPig('', true));
    setupHoldToTalk();
    const submitVoiceText = () => sendToPig($('#vc_text').value);
    // 常用的几句：点一下等于替用户说了这句话。
    $$('#vc_quick .vc-chip').forEach(b => {
      b.addEventListener('click', () => {
        if (voice.state === 'listening') cancelVoiceListening();
        sendToPig(b.dataset.q);
      });
    });
    $('#vcSendBtn').addEventListener('click', submitVoiceText);
    setupVoiceKeyboard();
    $('#vcPhotoBtn').addEventListener('click', handleVoicePhotoBtn);
    $('#vc_image_file').addEventListener('change', (e) => {
      addVoiceImageFiles(e.target.files);
      e.target.value = '';
    });
    $('#vc_text').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!e.repeat) submitVoiceText();
    });
    $('#vc_text').addEventListener('input', () => {
      syncVoiceCompose();
      fitVoiceText(false);
    });
    $$('#fridgeModeSeg .seg').forEach(b => {
      b.addEventListener('click', () => setFridgeMode(b.dataset.fmode));
    });
    // 小猪弹层或冰箱的 AI 模式开着时，Ctrl/⌘+V 直接把剪贴板里的图片塞进来
    document.addEventListener('paste', handleAiPaste);
    const bdEx = $('#bdExerciseInput');
    bdEx.addEventListener('input', () => {
      const v = parseFloat(bdEx.value);
      if (!isFinite(v) || v < 0) return;
      if (v > MAX_PLAUSIBLE_EXERCISE) return;
      dailyExercise = round1(v);
      // 防抖写库：每次按键改 in-memory + 进度条；攒够 EXERCISE_SAVE_DEBOUNCE_MS
      // 没新输入再 upsert，避免一串数字打出 5 次 PATCH。
      if (exerciseSaveTimer) clearTimeout(exerciseSaveTimer);
      // 记下编辑时的日期+值，flushPendingExerciseSave 用这份快照写库——
      // 这样切回前台/跨午夜触发 loadAll 时能先把它落库再读回，不会被默认值冲掉。
      pendingExerciseSave = {
        date: currentDate,
        value: dailyExercise,
        userId: session && session.user ? session.user.id : null,
      };
      persistPendingExerciseSave();
      exerciseSaveTimer = setTimeout(flushPendingExerciseSave, EXERCISE_SAVE_DEBOUNCE_MS);
      // 重算目标和圆环，但不刷新输入框（用户正在打字）
      $('#bdTarget').textContent = fmt(targetIntake());
      paintSummary(entriesTotal(todayEntries), targetIntake());
    });
    bdEx.addEventListener('blur', () => {
      if (bdEx.value === '' || !isFinite(parseFloat(bdEx.value))) {
        // 会话还没确认（快照模式）时不能删库里的行，否则随后 loadAll 读回旧值、
        // 界面悄悄回滚。先把输入框恢复成当前值，让用户稍后再清。
        if (!session) { renderToday(); return; }
        // 用户清空 = 回到默认；删掉今天的 override 行（没行 = 用 profile.exercise）。
        // 一并丢掉待写快照，否则它之后会把刚删的值又写回去。
        if (exerciseSaveTimer) { clearTimeout(exerciseSaveTimer); exerciseSaveTimer = null; }
        pendingExerciseSave = null;
        persistPendingExerciseSave();
        dailyExercise = profile ? profile.exercise : 0;
        clearDailyExerciseInDb(currentDate);
        renderToday();
      } else {
        // 失焦时把还在防抖窗口里的值立刻冲到库里，别等用户切走丢数据。
        flushPendingExerciseSave();
      }
    });

    [['deficit', '#deficitInput', '#saveDeficitBtn', '#cancelDeficitBtn'],
      ['weight', '#weightCurrentInput, #weightTargetInput', '#saveWeightBtn', '#cancelWeightBtn']].forEach(([key, inputs, save, cancel]) => {
      $$(inputs).forEach(el => {
        el.addEventListener('input', syncSettingsDraft);
        el.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          if (settingsDraft[key]) $(save).click(); else el.blur();
        });
      });
      $(cancel).addEventListener('click', () => clearSettingsDraft(key));
    });
    $('#entryCancelBtn').addEventListener('click', closeEntryEdit);
    $('#entrySaveBtn').addEventListener('click', handleSaveEntry);
    $('#entrySheet').addEventListener('click', (e) => { if (e.target === $('#entrySheet')) closeEntryEdit(); });
    ['#e_name', '#e_kcal'].forEach(sel => {
      $(sel).addEventListener('input', syncEntrySaveBtn);
      $(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) handleSaveEntry(); });
    });
    $('#saveDeficitBtn').addEventListener('click', async () => {
      const v = parseFloat($('#deficitInput').value);
      if (!isFinite(v) || v < 0) { toast('请输入有效数值'); return; }
      if (v > MAX_PLAUSIBLE_DEFICIT) {
        toast(`缺口不能超过 ${MAX_PLAUSIBLE_DEFICIT} 大卡`);
        return;
      }
      const btn = $('#saveDeficitBtn');
      btn.disabled = true; const old = btn.textContent; btn.textContent = '保存中…';
      const ok = await saveDeficit(round1(v));
      btn.disabled = false; btn.textContent = old;
      if (ok) { clearSettingsDraft('deficit'); renderToday(); renderStats(); toast('已保存', 'ok'); }
    });
    $('#saveWeightBtn').addEventListener('click', async () => {
      const cur = plausibleWeight($('#weightCurrentInput').value);
      const tgt = plausibleWeight($('#weightTargetInput').value);
      if (cur == null) { toast('请输入有效的当前体重（kg）'); return; }
      if (tgt == null) { toast('请输入有效的目标体重（kg）'); return; }
      const btn = $('#saveWeightBtn');
      btn.disabled = true; const old = btn.textContent; btn.textContent = '保存中…';
      const ok = await saveWeights(round1(cur), round1(tgt));
      btn.disabled = false; btn.textContent = old;
      if (ok) { clearSettingsDraft('weight'); renderToday(); toast('已保存', 'ok'); }
    });
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) { persistSnapshot(); return; }
      if (!session) return;
      const gen = syncBegin();
      try {
        await loadAll();
        renderAll();
        syncEnd(gen, false);
      } catch (e) {
        // 切回前台 loadAll 超时多半是网络还没恢复 / 连接挂死，
        // 或网络还没恢复——hardReset reload 替用户做手动刷新那一步，
        // 重建 supabase 客户端丢掉所有卡死的内部状态。reload 用过一次
        // 就只能落回 in-page forceReauth。
        if (isAuthError(e) || e.__timeout) {
          if (hardReset('visibilitychange/loadAll', isAuthError(e))) return;
          await forceReauth(e.__timeout ? '网络持续无响应，请检查网络后重新登录' : '会话已过期，请重新登录'); // showLogin 会把小标一起清掉
          return;
        }
        console.warn('[visibilitychange] loadAll failed:', e);
        syncEnd(gen, true);
      }
    });
  }

  async function afterAuth() {
    const uid = session.user.id;
    const epoch = sessionEpoch;
    const run = ++afterAuthRunSeq;
    setUserFromEmail(session.user.email);
    afterAuthInFlight = { uid, run };
    syncVoiceFab();
    // 这一轮的结果还算数吗？中途登出过（代次变了，哪怕同一账号又登回来）、
    // 换了账号、或会话没了，都不算。
    const stale = () => !session || session.user.id !== uid || sessionEpoch !== epoch;
    try {
      await loadAll();
      // loadAll 跑的这几秒里会话可能已经没了：用户点了登出、另一个标签页登出、
      // SDK 发现 refresh token 失效发了 SIGNED_OUT、或者已经换成另一个账号。
      // 那时登录页已经由 SIGNED_OUT/forceReauth 摆出来了，这里绝不能再
      // hideLogin 把它盖掉——否则页面看着像登录着，其实没有会话。
      // 同一账号在这期间重新登录的话，新的 SIGNED_IN 会另起一轮 afterAuth。
      if (stale()) return;
      appReadyUserId = uid; // 先标记，renderAll 里的 persistSnapshot 才会存这次的结果
      hideLogin();
      renderAll();
      scheduleMidnight();
    } catch (e) {
      console.warn('[afterAuth] loadAll failed:', e);
      // 会话在加载途中已经没了（同上）：登录页已在，别再 reload / 弹错。
      if (stale()) return;
      // 超时基本等于 token 坏了 / 内部 refresh 卡死。光 forceReauth 清不掉 supabase 客户端
      // 内部那些卡住的 promise，下一次 signInWithPassword 也会被拖垮——
      // 用户只能手动刷新。这里 hardReset 先 reload 一次替他做。
      if (isAuthError(e) || e.__timeout) {
        if (hardReset('afterAuth/loadAll', isAuthError(e))) return;
        await forceReauth(e.__timeout ? '网络持续无响应，请检查网络后重新登录' : '会话已过期，请重新登录');
        return;
      }
      // 非 auth 错误也必须把 init 遮罩收掉，否则 alert 关掉后用户
      // 永远停在「正在恢复会话」转圈圈上。
      hideInitOverlay();
      alert('加载数据失败：' + (e.message || e));
    } finally {
      if (afterAuthInFlight && afterAuthInFlight.run === run) afterAuthInFlight = null;
      syncVoiceFab();
    }
  }

  // ---------- Init ----------
  document.addEventListener('DOMContentLoaded', async () => {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      // 早期 return 走 showLogin 而不是只设 loginError 文案——
      // 否则 init 遮罩盖着登录页，用户根本看不到错误。
      showLogin('请先在 app.js 顶部配置 SUPABASE_URL 和 SUPABASE_ANON_KEY');
      return;
    }
    if (!window.supabase || !window.supabase.createClient) {
      showLogin('Supabase SDK 加载失败，请检查网络');
      return;
    }
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // 不传 lock：用 SDK 默认的无锁协调。原因见「---------- Auth ----------」处注释。
      }
    });
    setupEvents();

    // 登录覆盖层 HTML 默认就是可见的——init 期间用户看到登录页会忍不住点
    // 登录，跟后台 session 恢复 / refresh 并发（旧版 SDK 还会抢同一把 auth lock），把 supabase
    // 客户端内部状态搞死，最终连环出现「登录中→会话异常→登录超时」三连。
    // init 期间先禁用按钮，等 getSession 决定下一步（恢复成功隐藏遮罩 /
    // 失败 hardReset 走 reload / 无 session 走 showLogin 放回可点）。
    const loginBtn = $('#loginBtn');
    loginBtn.disabled = true;
    loginBtn.textContent = '正在恢复会话…';

    // ---- 首屏先用上次的快照画出来（见 SNAPSHOT_KEY 处注释）----
    // 之后 getSession/afterAuth 照常跑：成功就用新数据重画并收掉小标；
    // 会话真失效时 forceReauth/showLogin 会盖上登录页并清掉快照。
    let snapGen = null;
    const snap = readSnapshot();
    if (snap) {
      applySnapshot(snap);
      renderAll();
      hideLogin();
      snapGen = syncBegin();
    }

    // 终极兜底：12 秒内启动流程没走到"登录页可见"或"今日页可见"任一稳定态，
    // 就 hardReset（保留 token，reload 一次）。任何 await 卡死、forceReauth
    // 自己也卡的极端组合都能救回来。
    initWatchdog = setTimeout(() => {
      if (hardReset('init/watchdog 12s', false)) return; // 慢 ≠ 坏，token 留着
      // 已经 reload 过一次还是没稳定下来：这时 session 可能已经拿到、afterAuth 还在
      // 跑，光 showLogin 会把登录页盖在活着的会话上（此后手动登录会被去重吞掉）。
      // 走 forceReauth 把会话态一并清干净，让用户重新登录。
      forceReauth('启动反复无响应，请检查网络后重新登录').catch(() => {});
    }, 12000);
    function clearInitWatchdog() {
      if (initWatchdog) { clearTimeout(initWatchdog); initWatchdog = null; }
      sessionStorage.removeItem('cc_emergency_reset');
    }

    // 从 localStorage 恢复会话时 GoTrue 也会发一次 SIGNED_IN，而且是在 auth
    // 客户端内部初始化的通知链里同步 await 回调的。如果这时直接 await
    // afterAuth()，里面每个查询取 access token 都要 await getSession()，
    // 而 getSession() 又在等初始化完成——互相等死。表现就是：每次刷新
    // init/getSession 6 秒超时 → hardReset 把好端端的 token 清掉 → 重输密码。
    // （supabase 官方文档也警告不要在 onAuthStateChange 回调里调用其他
    // supabase 方法。）所以 init 阶段的会话恢复完全交给下面显式的
    // getSession 分支处理，这里跳过；initSettled 置真之后（登录页可见 /
    // 首屏加载启动）才响应真正由用户点登录触发的 SIGNED_IN。
    let initSettled = false;
    sb.auth.onAuthStateChange(async (event, sess) => {
      if (event === 'SIGNED_IN' && sess) {
        if (!initSettled) return;
        const uid = sess.user ? sess.user.id : null;
        session = sess;
        // 同一个用户已经加载好（或正在加载）：这是标签页重新聚焦 / 跨标签同步
        // 补发的 SIGNED_IN，不重跑 afterAuth；数据刷新交给 visibilitychange 那条路。
        if (uid && (uid === appReadyUserId || (afterAuthInFlight && afterAuthInFlight.uid === uid))) return;
        await afterAuth();
        clearInitWatchdog();
      } else if ((event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && sess) {
        // 保持本地 session 引用新鲜，否则 session.access_token 会过期、
        // 而 session.user.id 虽不变但拿到的整个对象越来越旧。
        session = sess;
      } else if (event === 'SIGNED_OUT') {
        session = null;
        sessionEpoch++;
        appReadyUserId = null;
        afterAuthInFlight = null; // 之后同一账号再登录要重新走完整 afterAuth
        userName = null;
        userKey = null;
        profile = null;
        deficit = DEFAULT_DEFICIT;
        weightCurrent = null;
        weightTarget = null;
        weightSetDate = null;
        if (midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null; }
        showLogin();
        clearInitWatchdog();
      }
    });

    // getSession 可能因 localStorage 里残留的坏 token 而抛错，
    // 也可能因为内部 refresh 卡死（fetch hang）而
    // 永远不返回——后者就是"关闭窗口重开后一直加载中"的根因。
    // 抛错 → 清 sb-* 重登；超时 → 保留 token reload 一次，再不行才重登。
    let existing = null;
    try {
      const r = await withTimeout(sb.auth.getSession(), 6000, 'init/getSession');
      existing = r && r.data ? r.data.session : null;
    } catch (e) {
      console.warn('[init] getSession failed:', e);
      // getSession 卡死/抛错 = 持久化 session 坏了。光 forceReauth 不够，
      // supabase 客户端内部那个挂住的 refresh promise 还在，下一次
      // signInWithPassword 也会被拖垮——hardReset reload 让客户端重建。
      // reload 过一次还死才落回 in-page 重登。
      // 抛错 = 持久化 session 坏了，清掉；超时 = 网络/refresh 卡住，token 留着。
      if (hardReset('init/getSession', !e.__timeout)) return;
      initSettled = true; // 放行登录页上用户手动登录触发的 SIGNED_IN
      await forceReauth(e.__timeout ? '网络持续无响应，请检查网络后重新登录' : '会话已重置，请重新登录');
      clearInitWatchdog();
      return;
    }
    initSettled = true;
    if (existing) {
      session = existing;
      await afterAuth();
      // 快照模式下的小标：加载成功收掉；非会话类失败（alert 那条路）显示「同步失败」。
      // 会话类失败走了 showLogin → syncReset，这里的 syncEnd 会因代次不同被忽略。
      if (snapGen != null) syncEnd(snapGen, appReadyUserId == null);
    } else {
      showLogin();
    }
    clearInitWatchdog();
  });
})();
