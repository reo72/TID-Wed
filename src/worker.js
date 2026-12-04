// Cloudflare Workers 版 API（server.js の /api/* を移植）。
// 静的ファイルは public/ を Workers Static Assets が配信し、/api/* だけこの Worker が処理します。
// データは KV（バインディング名 DATA）に保存します。
//   site            … config / events / news / foods / spots（初回は data/initial.json）
//   survey:<時刻>:<id> … アンケート1件ずつ（集計用の値はメタデータ、自由記述は本体）
//   session:<token> … 管理者セッション（4時間で自動失効）
//   rl:<種類>:<IP>  … 回数制限
// 管理者パスワードは Secret の ADMIN_PASSWORD に設定してください。
import seed from '../data/initial.json';

const MAX_BYTES = 16 * 1024;
const SESSION_TTL = 4 * 60 * 60;
const allowed = ['events', 'news', 'foods', 'spots'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(code, value) {
  return new Response(JSON.stringify(value), {
    status: code,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
const problem = (code, msg) => send(code, { error: msg });
const normalize = (s, max = 250) => String(s ?? '').trim().slice(0, max);
const clientIp = (req) => req.headers.get('CF-Connecting-IP') || 'unknown';

async function getBody(req) {
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw new HttpError(413, '送信サイズが大きすぎます');
  try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'JSONの形式が正しくありません'); }
}

async function loadSite(env) {
  const site = await env.DATA.get('site', 'json');
  if (site) return site;
  const { surveys, ...rest } = seed;
  return structuredClone(rest);
}
const saveSite = (env, site) => env.DATA.put('site', JSON.stringify(site));

// KV の TTL は最短60秒・結果整合なので、おおよその回数制限です。
async function limiter(env, key, count, windowSec) {
  const k = `rl:${key}`;
  const now = Date.now();
  let entry = await env.DATA.get(k, 'json');
  if (!entry || now > entry.until) entry = { num: 0, until: now + windowSec * 1000 };
  entry.num++;
  const ttl = Math.max(60, Math.ceil((entry.until - now) / 1000));
  await env.DATA.put(k, JSON.stringify(entry), { expirationTtl: ttl });
  return entry.num <= count;
}

const bearer = (req) => String(req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
async function isAdmin(env, req) {
  const token = bearer(req);
  return Boolean(token && /^[0-9a-f]{64}$/.test(token) && (await env.DATA.get(`session:${token}`)));
}

async function sha256(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}
async function passwordMatches(guess, secret) {
  const [a, b] = await Promise.all([sha256(guess), sha256(secret)]);
  return crypto.subtle.timingSafeEqual(a, b);
}
function randomHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function scopeItem(type, input, old = {}) {
  const schemas = {
    events: { title: 120, category: 40, time: 80, date: 90, location: 140, description: 800, status: 40, image: 120 },
    news: { title: 180, date: 40, category: 40, description: 1200 },
    foods: { title: 120, category: 40, location: 140, description: 800, status: 40, image: 120 },
    spots: { title: 120, category: 40, description: 600 },
  };
  const rules = schemas[type], next = { ...old };
  for (const [k, max] of Object.entries(rules)) if (Object.hasOwn(input, k)) next[k] = normalize(input[k], max);
  if (type === 'events') next.featured = Boolean(input.featured);
  if (type === 'news') next.important = Boolean(input.important);
  if (type === 'foods') next.price = Math.max(0, Math.min(100000, Number(input.price) || 0));
  if (type === 'spots') { next.x = Math.max(5, Math.min(95, Number(input.x) || 50)); next.y = Math.max(7, Math.min(93, Number(input.y) || 50)); }
  if (!next.title) throw new HttpError(400, '名前またはタイトルが必要です');
  if (type === 'events' || type === 'foods') if (next.image && !/^[a-z0-9-]+\.(webp|png|jpe?g)$/.test(next.image)) next.image = 'fantasy-campus.webp';
  next.id = old.id || crypto.randomUUID();
  return next;
}

async function listSurveys(env) {
  const keys = [];
  let cursor;
  do {
    const page = await env.DATA.list({ prefix: 'survey:', cursor });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys; // キー名に時刻が入っているので古い順
}

async function routeApi(req, env, url) {
  const p = url.pathname, m = req.method;
  if (p === '/api/bootstrap' && m === 'GET') {
    const site = await loadSite(env);
    return send(200, { config: site.config, events: site.events, news: site.news, foods: site.foods, spots: site.spots, adminEnabled: Boolean(env.ADMIN_PASSWORD) });
  }
  if (p === '/api/health' && m === 'GET') return send(200, { ok: true, service: 'TID 2027' });
  if (p === '/api/survey' && m === 'POST') {
    if (!(await limiter(env, `survey:${clientIp(req)}`, 5, 60 * 60))) return problem(429, '短時間の回答が多すぎます。後ほどお試しください');
    const input = await getBody(req);
    const satisfaction = Number(input.satisfaction), staff = Number(input.staff);
    const categories = ['ステージ', '展示', '体験', '飲食', 'その他'];
    if (!Number.isInteger(satisfaction) || satisfaction < 1 || satisfaction > 5 || !Number.isInteger(staff) || staff < 1 || staff > 5) return problem(400, '満足度を2項目とも選んでください');
    const favorites = Array.isArray(input.favorites) ? input.favorites.filter((x) => categories.includes(x)).slice(0, 5) : [];
    if (input.consent !== true) return problem(400, '送信内容の取り扱いを確認してください');
    const id = crypto.randomUUID(), timestamp = new Date().toISOString();
    await env.DATA.put(`survey:${timestamp}:${id}`, normalize(input.comment, 500), { metadata: { id, timestamp, satisfaction, staff, favorites } });
    return send(201, { ok: true, message: 'ご回答ありがとうございました！' });
  }
  if (p === '/api/admin/login' && m === 'POST') {
    if (!env.ADMIN_PASSWORD) return problem(503, '管理機能にはADMIN_PASSWORDの設定が必要です');
    if (!(await limiter(env, `login:${clientIp(req)}`, 12, 15 * 60))) return problem(429, '試行回数が多すぎます。15分後にお試しください');
    const body = await getBody(req);
    if (!(await passwordMatches(String(body.password || ''), env.ADMIN_PASSWORD))) return problem(401, 'パスワードが違います');
    const token = randomHex(32);
    await env.DATA.put(`session:${token}`, '1', { expirationTtl: SESSION_TTL });
    return send(200, { token, expiresIn: SESSION_TTL });
  }
  if (!p.startsWith('/api/admin/')) return problem(404, 'APIが見つかりません');
  if (!(await isAdmin(env, req))) return problem(401, '管理者ログインが必要です');
  if (p === '/api/admin/logout' && m === 'POST') { await env.DATA.delete(`session:${bearer(req)}`); return send(200, { ok: true }); }
  if (p === '/api/admin/surveys' && m === 'GET') {
    const keys = await listSurveys(env);
    const counts = [0, 0, 0, 0, 0], staffCounts = [0, 0, 0, 0, 0];
    for (const { metadata: x } of keys) if (x) { counts[x.satisfaction - 1]++; staffCounts[x.staff - 1]++; }
    const latestKeys = keys.slice(-100).reverse();
    const latest = await Promise.all(latestKeys.map(async ({ name, metadata }) => ({ ...metadata, comment: (await env.DATA.get(name)) || '' })));
    return send(200, { total: keys.length, satisfaction: counts, staff: staffCounts, latest });
  }
  if (p === '/api/admin/config' && m === 'PUT') {
    const data = await getBody(req);
    const site = await loadSite(env);
    const keys = { festivalName: 80, year: 8, catchphrase: 140, subtitle: 140, dates: 140, hours: 140, location: 160, notice: 600 };
    for (const [k, max] of Object.entries(keys)) if (Object.hasOwn(data, k)) site.config[k] = normalize(data[k], max);
    if (['preview', 'public', 'live', 'closed'].includes(data.mode)) site.config.mode = data.mode;
    site.config.lastUpdated = new Date().toISOString().slice(0, 10);
    await saveSite(env, site);
    return send(200, { ok: true });
  }
  const match = p.match(/^\/api\/admin\/(events|news|foods|spots)(?:\/([^/]+))?$/);
  if (!match || !allowed.includes(match[1])) return problem(404, '管理APIが見つかりません');
  const [, type, rawId] = match;
  const id = rawId && decodeURIComponent(rawId);
  const site = await loadSite(env);
  if (m === 'POST' && !id) {
    const item = scopeItem(type, await getBody(req));
    site[type].unshift(item); await saveSite(env, site);
    return send(201, { ok: true, item });
  }
  const index = site[type].findIndex((item) => item.id === id);
  if (index < 0) return problem(404, 'データが見つかりません');
  if (m === 'PUT') {
    const item = scopeItem(type, await getBody(req), site[type][index]);
    site[type][index] = item; await saveSite(env, site);
    return send(200, { ok: true, item });
  }
  if (m === 'DELETE') { site[type].splice(index, 1); await saveSite(env, site); return send(200, { ok: true }); }
  return problem(405, '対応していない操作です');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await routeApi(req, env, url);
    } catch (err) {
      console.error(err);
      return problem(err instanceof HttpError ? err.status : 400, err.message || 'リクエストを処理できませんでした');
    }
  },
};
