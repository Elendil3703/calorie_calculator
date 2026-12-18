// Supabase Edge Function: voice-greeting
// 语音记录弹层里菠萝小猪的开场白：按现在几点、今天已经吃了什么，说一句问候 + 建议 + 提问。
// 要的是快，所以用最小的模型（Haiku）、关掉思考。前端自己有一句本地兜底，这里失败了也不影响记录。
//
// Deploy:
//   supabase functions deploy voice-greeting
//   （ANTHROPIC_API_KEY 和 estimate-calories 共用，不用再设）
//
// Front-end calls it via:
//   sb.functions.invoke('voice-greeting', { body: { now: '12:35', target: 2050, eaten: 550, entries: [...] } })

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const MODEL = 'claude-haiku-5-5';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SYSTEM_PROMPT = `你是「菠萝小猪」，一个记热量 app 里的语音小助手。用户刚点开语音记录，你先开口说一句话，他听完就会告诉你这一顿吃了什么。

你会收到：现在的时间、今天的热量目标、已经吃了多少、还剩多少（负数表示超了）、今天已经记下的每一条（时间、名字、大卡）、今天是不是放纵日。

这句话要做三件事，按顺序：
1. 按时间打个招呼，并猜他现在最可能要记哪一餐，直接问出来。猜的时候要看已经记了什么：比如中午 12 点半、午饭时间段还没有记录，就问「吃午饭了没有？」；如果刚刚已经记过一顿正餐，这次多半是加餐、饮料或者补记，就别再问同一餐。
2. 按今天的摄入情况给一句很短的建议：还剩很多就说可以放心吃、吃点扎实的；剩得不多就建议吃清淡点、少一点；已经超了就坦白说超了，劝他这顿轻一点，别说教。放纵日就别劝了。建议里可以提一个具体的数字（比如还剩多少大卡），最多一个。
3. 最后用一个问句收尾，问他要记什么。

格式要求：
- 口语，像朋友说话，可以用「哎呀」「呀」这种语气词，不要客套话，不要表情符号。
- 总共不超过 36 个汉字，一到两句。数字用阿拉伯数字。
- 只输出这句话本身，不要引号，不要解释，不要换行。

例子（只是语气参考，内容要按实际数据写）：
- 早上好呀，吃早餐了没有？今天还一口没记，想记点什么？
- 中午啦，吃午饭了没有？还剩 1500 大卡，放心吃，吃了啥？
- 哎呀今天已经超了 200 大卡，晚饭清淡点吧，这顿吃了什么？`;

type RawEntry = { name?: unknown; calories?: unknown; time?: unknown };

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return json({ error: '未登录' }, 401);
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return json({ error: '认证失败' }, 401);
    }

    const body = await req.json().catch(() => ({}));
    // 时间由前端按用户本地时间给（这里拿不到时区）。格式不对就不猜，直接报错让前端用本地兜底。
    const now = typeof body.now === 'string' && /^\d{1,2}:\d{2}$/.test(body.now) ? body.now : '';
    if (!now) return json({ error: '缺少时间' }, 400);
    const num = (v: unknown) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) && Math.abs(n) <= 100000 ? n : null;
    };
    const target = num(body.target);
    const eaten = num(body.eaten) ?? 0;
    const cheat = body.cheat === true;

    // 记录最多带 30 条，名字截到 40 字：只是给模型看个大概，不用全。
    const entries: { time: string; name: string; calories: number }[] = [];
    for (const it of (Array.isArray(body.entries) ? body.entries as RawEntry[] : []).slice(0, 30)) {
      const calories = num(it?.calories);
      const name = String(it?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (calories == null || !name) continue;
      const time = typeof it?.time === 'string' && /^\d{1,2}:\d{2}$/.test(it.time) ? it.time : '';
      entries.push({ time, name, calories });
    }

    const lines = [
      `现在时间：${now}`,
      target != null && target > 0
        ? `今天目标 ${target} 大卡，已经吃了 ${eaten} 大卡，${target - eaten >= 0 ? `还剩 ${target - eaten}` : `超了 ${eaten - target}`} 大卡`
        : `已经吃了 ${eaten} 大卡（没有设目标）`,
      `放纵日：${cheat ? '是' : '否'}`,
      entries.length
        ? '今天已经记下的：\n' + entries.map((e) => `- ${e.time || '--:--'} ${e.name} ${e.calories} 大卡`).join('\n')
        : '今天还没有任何记录。',
    ];

    const claudeResponse = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODEL,
        // 只要一句话。思考关掉了，这点额度只算正文，够用。
        max_tokens: 300,
        // Haiku 5.5 默认会思考；这里图快，直接关掉（effort 在 high 及以下才允许关）。
        thinking: { type: 'disabled' },
        output_config: { effort: 'low' },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: lines.join('\n') }],
      }),
    });

    if (!claudeResponse.ok) {
      const errText = await claudeResponse.text();
      console.error('Anthropic API error:', claudeResponse.status, errText);
      return json({
        error: 'AI 服务异常',
        detail: `Anthropic ${claudeResponse.status}: ${errText.slice(0, 500)}`,
      }, 502);
    }

    const claudeData = await claudeResponse.json();
    // Haiku 5.5 被安全分类器拒绝时没有服务端备用模型，直接当失败，前端用本地那句。
    if (claudeData?.stop_reason === 'refusal') {
      return json({ error: 'AI 拒绝了', detail: `refusal: ${claudeData?.stop_details?.category ?? 'unknown'}` }, 502);
    }
    type Block = { type?: string; text?: string };
    const blocks: Block[] = Array.isArray(claudeData?.content) ? claudeData.content : [];
    const greeting = blocks.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('')
      .replace(/\s*[\r\n]+\s*/g, '') // 中文句子之间不要空格，换行直接接上
      .replace(/\s+/g, ' ')
      .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
      .trim();
    // 太长的塞不进气泡（提示里要的是 36 字以内），空的也不能用。
    if (!greeting || greeting.length > 60) {
      console.error('Unusable greeting:', claudeData?.stop_reason, greeting);
      return json({ error: 'AI 返回格式异常', detail: `stop_reason: ${claudeData?.stop_reason} | raw: ${greeting.slice(0, 200)}` }, 502);
    }

    return json({ greeting, model: claudeData?.model || MODEL });
  } catch (e) {
    console.error('Unhandled error:', e);
    const err = e as Error;
    return json({ error: '函数内部错误', detail: `${err.name || 'Error'}: ${err.message || String(e)}` }, 500);
  }
});

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
