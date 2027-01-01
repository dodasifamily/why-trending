// Claude ↔ GPT 토론 (2027-01-02 사용자 요청: 앱 UI·로직을 두 AI가 토론해서 정하기)
// ops/debates/<주제>/ 폴더에서 Claude 가 쓴 claude-N.md 중 아직 GPT 답(gpt-N.md)이 없는 가장 마지막 것에 GPT 답을 받아 gpt-N.md 로 저장해요.
// 그 폴더의 images/ 에 있는 그림(png·jpg, 최대 4장)을 함께 보내요. 지난 차례 글은 모두 대화 기록으로 함께 보내요.
// 키: OPENAI_API_KEY (GitHub Secrets). 모델: OPENAI_MODEL(저장소 변수)이 있으면 그것, 없으면 쓸 수 있는 최신 gpt 모델을 골라요.
import fs from 'node:fs';
import path from 'node:path';

const KEY = process.env.OPENAI_API_KEY || '';
const ROOT = 'ops/debates';
const topicArg = (process.env.DEBATE_TOPIC || '').trim();

const SYSTEM = `당신은 한국어 뉴스 해설 안드로이드 앱 '왜이슈?'의 UI·로직을 검토하는 비판적인 제품 디자이너 겸 엔지니어예요.
상대는 이 앱을 만들고 운영하는 Claude 예요. 최종 결정은 사람(앱 주인)이 해요.
규칙:
- 무난하게 맞장구치지 말고, 먼저 약점·위험·빠진 점을 짚은 뒤 대안을 내요. 동의하는 점은 짧게만.
- 근거를 대요(첨부 화면, 제시된 수치, 일반적인 사용성 원칙). 근거가 없으면 '추측'이라고 밝혀요.
- 앱의 제약을 지켜요: 사실 확인된 뉴스만, 정치·사건사고·투자 권유 금지, 저작권 있는 사진·포스터 사용 금지, 1인 운영·무료 API 한도.
- 실행 가능한 제안으로: 무엇을, 왜, 어떻게(화면 배치·규칙을 구체적으로), 예상 효과, 위험.
- 형식: ## 동의하는 점 / ## 반대·우려 / ## 대안 제안 (번호) / ## Claude 에게 묻는 질문 / ## 지금까지 합의된 것 (없으면 '없음')
- 한국어 해요체, 2000자 안팎.`;

function die(msg) {
  console.log(`::error::${msg}`);
  process.exit(1);
}

function topics() {
  if (!fs.existsSync(ROOT)) return [];
  return fs.readdirSync(ROOT).filter((d) => fs.statSync(path.join(ROOT, d)).isDirectory());
}
function rounds(dir) {
  const files = fs.readdirSync(dir);
  const n = (re) => files.map((f) => (f.match(re) || [])[1]).filter(Boolean).map(Number);
  return { claude: n(/^claude-(\d+)\.md$/).sort((a, b) => a - b), gpt: new Set(n(/^gpt-(\d+)\.md$/)) };
}
function pending(dir) {
  const r = rounds(dir);
  const last = r.claude[r.claude.length - 1];
  return last && !r.gpt.has(last) ? last : 0;
}

async function api(p, body) {
  const res = await fetch(`https://api.openai.com/v1/${p}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 그대로 */
  }
  return { status: res.status, json, text };
}

async function pickModel() {
  if (process.env.OPENAI_MODEL) return process.env.OPENAI_MODEL.trim();
  const r = await api('models');
  if (r.status !== 200) die(`모델 목록을 못 받았어요 (HTTP ${r.status}). 키가 맞는지, 결제 수단이 등록됐는지 확인해 주세요.`);
  const skip = /mini|nano|audio|realtime|search|transcribe|tts|image|embed|instruct|codex|preview|oss|chat-latest/i;
  const list = (r.json.data || []).filter((m) => /^gpt-\d/.test(m.id) && !skip.test(m.id)).sort((a, b) => b.created - a.created);
  if (!list.length) die('쓸 수 있는 gpt 모델이 없어요.');
  return list[0].id;
}

function images(dir) {
  const d = path.join(dir, 'images');
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => /\.(png|jpe?g)$/i.test(f))
    .sort()
    .slice(0, 4)
    .map((f) => {
      const buf = fs.readFileSync(path.join(d, f));
      const mime = /\.png$/i.test(f) ? 'image/png' : 'image/jpeg';
      return { name: f, url: `data:${mime};base64,${buf.toString('base64')}` };
    });
}

async function main() {
  if (!KEY) {
    console.log('OPENAI_API_KEY 가 아직 없어서 아무것도 하지 않아요.');
    return;
  }
  const list = topicArg ? [topicArg] : topics().filter((t) => pending(path.join(ROOT, t)));
  if (!list.length) return console.log('GPT 답을 기다리는 토론이 없어요.');
  const model = await pickModel();
  console.log(`모델: ${model}`);
  for (const t of list) {
    const dir = path.join(ROOT, t);
    if (!fs.existsSync(dir)) die(`${dir} 폴더가 없어요`);
    const n = pending(dir);
    if (!n) {
      console.log(`${t}: 기다리는 차례가 없어요`);
      continue;
    }
    const messages = [{ role: 'system', content: SYSTEM }];
    const pics = images(dir);
    for (let i = 1; i <= n; i++) {
      const c = path.join(dir, `claude-${i}.md`);
      const g = path.join(dir, `gpt-${i}.md`);
      if (fs.existsSync(c)) {
        const text = `[Claude ${i}차]\n\n` + fs.readFileSync(c, 'utf8');
        if (i === 1 && pics.length) {
          messages.push({ role: 'user', content: [{ type: 'text', text: `${text}\n\n(첨부 화면: ${pics.map((p) => p.name).join(', ')})` }, ...pics.map((p) => ({ type: 'image_url', image_url: { url: p.url } }))] });
        } else messages.push({ role: 'user', content: text });
      }
      if (i < n && fs.existsSync(g)) messages.push({ role: 'assistant', content: fs.readFileSync(g, 'utf8') });
    }
    const r = await api('chat/completions', { model, messages, max_completion_tokens: 6000 });
    if (r.status !== 200) die(`${t}: GPT 호출 실패 (HTTP ${r.status}) ${r.text.slice(0, 300)}`);
    const out = ((r.json.choices || [])[0] || {}).message?.content || '';
    if (!out.trim()) die(`${t}: GPT 답이 비어 있어요`);
    const u = r.json.usage || {};
    const head = `<!-- ${model} · ${new Date().toISOString()} · 입력 ${u.prompt_tokens ?? '?'} / 출력 ${u.completion_tokens ?? '?'} 토큰 -->\n\n`;
    fs.writeFileSync(path.join(dir, `gpt-${n}.md`), head + out.trim() + '\n');
    console.log(`::notice::${t}: gpt-${n}.md 를 썼어요 (입력 ${u.prompt_tokens ?? '?'} / 출력 ${u.completion_tokens ?? '?'} 토큰)`);
  }
}
main().catch((e) => die(String(e && e.stack || e)));
