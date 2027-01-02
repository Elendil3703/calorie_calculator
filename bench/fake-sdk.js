// 假后端：只给测量用
(() => {
  const pad = n => String(n).padStart(2, '0');
  const day = i => { const d = new Date(Date.now() - i * 864e5); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const foods = ['牛奶', '米饭', '鸡胸肉沙拉', '牛肉面', '苹果', '拿铁', '麻辣香锅', '酸奶'];
  let id = 1;
  const entry = (i, k) => ({ id: 'e' + id++, name: foods[(i + k) % 8], calories: 120 + 37 * k, mode: k % 2 ? 'ai' : 'direct', detail: 'AI 估算', date: day(i), created_at: new Date(Date.now() - i * 864e5 - k * 36e5).toISOString() });
  const db = {
    settings: [{ threshold: 400, weight_current: 72, weight_target: 66, weight_set_date: day(20) }],
    entries: [].concat(...Array.from({ length: 30 }, (_, i) => Array.from({ length: 7 }, (_, k) => entry(i, k)))),
    daily_exercise: [], daily_deficit: Array.from({ length: 30 }, (_, i) => ({ date: day(i), kcal: 400 })), cheat_days: [],
    fridge_items: Array.from({ length: 20 }, (_, i) => ({ id: 'f' + i, name: foods[i % 8] + i, kcal: 60 + i * 9, basis: i % 2 ? 'per_serving' : 'per_100g', expiry_date: null, volume_total_ml: i % 3 ? null : 1000, volume_used_ml: 200, created_at: new Date().toISOString() })),
  };
  const q = table => {
    let rows = db[table] || [], one = false, ins = null;
    const f = { then: (ok, no) => new Promise(r => setTimeout(r, 30)).then(() => ({ data: one ? (ins || rows)[0] || null : ins || rows, error: null })).then(ok, no) };
    for (const m of ['select', 'order', 'limit', 'delete', 'update', 'upsert']) f[m] = () => f;
    f.eq = (c, v) => { if (c !== 'user_id') rows = rows.filter(r => r[c] === v); return f; };
    f.gte = (c, v) => { rows = rows.filter(r => r[c] >= v); return f; };
    f.lt = (c, v) => { rows = rows.filter(r => r[c] < v); return f; };
    f.lte = (c, v) => { rows = rows.filter(r => r[c] <= v); return f; };
    f.maybeSingle = f.single = () => { one = true; return f; };
    f.insert = p => { ins = [].concat(p).map(r => ({ id: 'e' + id++, created_at: new Date().toISOString(), date: day(0), ...r })); return f; };
    return f;
  };
  const session = { user: { id: 'u1', email: '' }, access_token: 'x' };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const replies = {
    'voice-greeting': { greeting: '中午啦，吃午饭了没有？还剩 860 大卡，来点清淡的吧。' },
    transcribe: { ready: true, text: '喝了一杯牛奶' },
  };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session } }), onAuthStateChange: () => ({ data: {} }), signOut: async () => ({}) },
    from: q,
    functions: { invoke: async (name, o) => {
      await wait(name === 'pig-agent' ? 900 : 120);
      if (name !== 'pig-agent') return { data: replies[name], error: null };
      const t = o.body.text;
      if (/分析|一周/.test(t)) return { data: { say: '今天整体还不错，就是下午有点多。', detail: Array(5).fill('早餐的牛奶和鸡蛋搭配得很好，蛋白质够了；中午的麻辣香锅油有点多，占了差不多一半的热量。').join('\n'), actions: [] }, error: null };
      return { data: { say: '好的，记下啦！', actions: [{ type: 'add_entry', name: '牛奶', calories: 150 }, { type: 'add_entry', name: '煎蛋', calories: 90 }] }, error: null };
    } },
  }) };
})();
