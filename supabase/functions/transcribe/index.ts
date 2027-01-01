// Supabase Edge Function: transcribe
// 小猪的语音输入：网页录一段音传上来，交给 OpenAI 的 gpt-transcribe 转成文字。
// 不用浏览器自带的语音识别：iOS 27 的 Safari 第二次起就听不到声音（WebKit 321436）。
// Claude 的 API 只收文字和图片，不收音频，所以这一步用 OpenAI。
//
// Deploy:
//   supabase secrets set OPENAI_API_KEY=sk-...
//   supabase functions deploy transcribe
//
// Front-end calls it via:
//   sb.functions.invoke('transcribe', { body: { ping: true } })  → { ready }，没配 key 时 ready 是 false
//   sb.functions.invoke('transcribe', { body: FormData })        → { text }
//     FormData: audio（录音文件）、keywords（可重复，冰箱里的食物名，帮它听准）

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const MODEL = 'gpt-transcribe';
// 前端最长录 60 秒，正常不到 1 MB。这里只是挡住不正常的大文件。
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
// OpenAI 按文件名的后缀认格式，后缀要和录音的类型对上。
const EXT: Record<string, string> = {
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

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

    if (!(req.headers.get('Content-Type') ?? '').includes('multipart/form-data')) {
      return json({ ready: OPENAI_API_KEY !== '' });
    }
    if (!OPENAI_API_KEY) return json({ error: '语音还没配置好，先打字吧' }, 503);

    const form = await req.formData();
    const audio = form.get('audio');
    if (!(audio instanceof File) || audio.size === 0) return json({ error: '没收到录音' }, 400);
    if (audio.size > MAX_AUDIO_BYTES) return json({ error: '录音太长了' }, 413);
    const mime = audio.type.split(';')[0].trim().toLowerCase();
    const ext = EXT[mime];
    if (!ext) return json({ error: '不支持这种录音格式', detail: mime || '(空)' }, 400);

    const out = new FormData();
    out.append('file', new File([audio], `speech.${ext}`, { type: mime }));
    out.append('model', MODEL);
    out.append('languages[]', 'zh');
    out.append('languages[]', 'en');
    // 里面有 < > 或换行的话，OpenAI 会把整个请求拒掉。
    for (const k of form.getAll('keywords').slice(0, 30)) {
      const word = String(k).replace(/[<>\s]+/g, ' ').trim().slice(0, 30);
      if (word) out.append('keywords[]', word);
    }

    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: out,
    });
    if (!res.ok) {
      const errText = await res.text();
      console.error('OpenAI API error:', res.status, errText);
      return json({ error: '语音转文字失败', detail: `OpenAI ${res.status}: ${errText.slice(0, 300)}` }, 502);
    }
    const data = await res.json();
    return json({ text: typeof data?.text === 'string' ? data.text.trim() : '' });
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
