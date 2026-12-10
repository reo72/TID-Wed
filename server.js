'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const BASE = __dirname;
const PUBLIC = path.join(BASE, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(BASE, 'data');
const DATA_FILE = path.join(DATA_DIR, 'site-data.json');
const SEED_FILE = path.join(BASE, 'data', 'initial.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
// サーバー専用設定。MWSの環境変数を設定した場合はそちらを優先します。
// このファイルは public/ の外側にあり、HTTPの静的配信対象外です。
let localAdminPassword = '';
try {
 const localConfig = JSON.parse(fs.readFileSync(path.join(BASE, 'admin-config.json'), 'utf8'));
 if (typeof localConfig.adminPassword === 'string') localAdminPassword = localConfig.adminPassword;
} catch (err) {
 if (err.code !== 'ENOENT') console.warn('[TID 2027] admin-config.json could not be read:', err.message);
}
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || localAdminPassword;
const MAX_BYTES = 16 * 1024;
const sessions = new Map();
const attempts = new Map();
fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.copyFileSync(SEED_FILE, DATA_FILE);
let store;
try { store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
catch (err) { console.error('Cannot read site data:', err); process.exit(1); }
let serialWrite = Promise.resolve();
function save() {
 const content = JSON.stringify(store, null, 2);
 serialWrite = serialWrite.catch(() => {}).then(async () => {
   const tmp = `${DATA_FILE}.${process.pid}.tmp`;
   await fs.promises.writeFile(tmp, content, { mode: 0o600 });
   await fs.promises.rename(tmp, DATA_FILE);
 });
 return serialWrite;
}
function send(res, code, value, headers={}) {
 const payload = JSON.stringify(value);
 res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...headers });
 res.end(payload);
}
function problem(res, code, msg) { return send(res, code, {error:msg}); }
function normalize(s, max=250) { return String(s ?? '').trim().slice(0,max); }
function limiter(key, count, windowMs) {
 const now=Date.now(); let entry=attempts.get(key);
 if (!entry || now>entry.until) entry={num:0,until:now+windowMs};
 entry.num++; attempts.set(key,entry);
 if (attempts.size>3000) for(const [k,v] of attempts) if(v.until<now) attempts.delete(k);
 return entry.num<=count;
}
async function getBody(req) {
 return new Promise((resolve,reject) => {
  const chunks=[];let size=0;
  req.on('data',buf=>{size+=buf.length;if(size>MAX_BYTES){reject(new Error('送信サイズが大きすぎます'));req.destroy();return;}chunks.push(buf);});
  req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'));}catch(e){reject(new Error('JSONの形式が正しくありません'));}});
  req.on('error',reject);
 });
}
function isAdmin(req) {
 const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 const expiry=sessions.get(token);
 return Boolean(token && expiry && expiry>Date.now());
}
function scopeItem(type,input,old={}) {
 const schemas={
  events: {title:120,category:40,time:80,date:90,location:140,description:800,status:40,image:120},
  news: {title:180,date:40,category:40,description:1200},
  foods: {title:120,category:40,location:140,description:800,status:40,image:120},
  spots: {title:120,category:40,description:600}
 };
 const rules=schemas[type], next={...old};
 for(const [k,max] of Object.entries(rules)) if(Object.hasOwn(input,k)) next[k]=normalize(input[k],max);
 if(type==='events') next.featured=Boolean(input.featured);
 if(type==='news') next.important=Boolean(input.important);
 if(type==='foods') next.price=Math.max(0,Math.min(100000,Number(input.price)||0));
 if(type==='spots') { next.x=Math.max(5,Math.min(95,Number(input.x)||50));next.y=Math.max(7,Math.min(93,Number(input.y)||50)); }
 if(!next.title) throw Error('名前またはタイトルが必要です');
 if(type==='events'||type==='foods') if(next.image && !/^[a-z0-9-]+\.(webp|png|jpe?g)$/.test(next.image)) next.image='fantasy-campus.webp';
 next.id=old.id||crypto.randomUUID();
 return next;
}
const allowed=['events','news','foods','spots'];
async function routeApi(req,res,url) {
 const p=url.pathname;
 if(p==='/api/bootstrap'&&req.method==='GET') return send(res,200,{config:store.config,events:store.events,news:store.news,foods:store.foods,spots:store.spots,adminEnabled:Boolean(ADMIN_PASSWORD)});
 if(p==='/api/health'&&req.method==='GET') return send(res,200,{ok:true,service:'TID 2027'});
 if(p==='/api/survey'&&req.method==='POST') {
   const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
   if(!limiter(`survey:${ip}`,5,60*60*1000)) return problem(res,429,'短時間の回答が多すぎます。後ほどお試しください');
   const input=await getBody(req);
   const satisfaction=Number(input.satisfaction),staff=Number(input.staff);
   const categories=['ステージ','展示','体験','飲食','その他'];
   if(!Number.isInteger(satisfaction)||satisfaction<1||satisfaction>5||!Number.isInteger(staff)||staff<1||staff>5) return problem(res,400,'満足度を2項目とも選んでください');
   const favorites=Array.isArray(input.favorites)?input.favorites.filter(x=>categories.includes(x)).slice(0,5):[];
   const consent= input.consent===true;
   if(!consent) return problem(res,400,'送信内容の取り扱いを確認してください');
   const entry={id:crypto.randomUUID(),timestamp:new Date().toISOString(),satisfaction,staff,favorites,comment:normalize(input.comment,500)};
   store.surveys.push(entry);
   await save();
   return send(res,201,{ok:true,message:'ご回答ありがとうございました！'});
 }
 if(p==='/api/admin/login'&&req.method==='POST') {
  if(!ADMIN_PASSWORD) return problem(res,503,'管理機能にはADMIN_PASSWORD環境変数の設定が必要です');
  const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  if(!limiter(`login:${ip}`,12,15*60*1000)) return problem(res,429,'試行回数が多すぎます。15分後にお試しください');
  const body=await getBody(req);
  const guess=Buffer.from(String(body.password||''));const secret=Buffer.from(ADMIN_PASSWORD);
  if(guess.length!==secret.length||!crypto.timingSafeEqual(guess,secret)) return problem(res,401,'パスワードが違います');
  const token=crypto.randomBytes(32).toString('hex');sessions.set(token,Date.now()+4*60*60*1000);
  return send(res,200,{token,expiresIn:14400});
 }
 if(!p.startsWith('/api/admin/')) return problem(res,404,'APIが見つかりません');
 if(!isAdmin(req)) return problem(res,401,'管理者ログインが必要です');
 if(p==='/api/admin/logout'&&req.method==='POST') {const tok=req.headers.authorization.replace(/^Bearer\s+/i,'');sessions.delete(tok);return send(res,200,{ok:true});}
 if(p==='/api/admin/surveys'&&req.method==='GET') {
  const counts=[0,0,0,0,0], staffCounts=[0,0,0,0,0];for(const x of store.surveys){counts[x.satisfaction-1]++;staffCounts[x.staff-1]++;}
  return send(res,200,{total:store.surveys.length,satisfaction:counts,staff:staffCounts,latest:store.surveys.slice(-100).reverse()});
 }
 if(p==='/api/admin/config'&&req.method==='PUT') {
  const data=await getBody(req);
  const keys={festivalName:80,year:8,catchphrase:140,subtitle:140,dates:140,hours:140,location:160,notice:600};
  for(const [k,max] of Object.entries(keys)) if(Object.hasOwn(data,k)) store.config[k]=normalize(data[k],max);
  if(['preview','public','live','closed'].includes(data.mode))store.config.mode=data.mode;
  store.config.lastUpdated=new Date().toISOString().slice(0,10);await save();return send(res,200,{ok:true});
 }
 const match=p.match(/^\/api\/admin\/(events|news|foods|spots)(?:\/([^/]+))?$/);
 if(!match) return problem(res,404,'管理APIが見つかりません');
 const [,type,id]=match;
 if(req.method==='POST'&&!id) {
  const item=scopeItem(type,await getBody(req));store[type].unshift(item);await save();return send(res,201,{ok:true,item});
 }
 const index=store[type].findIndex(item=>item.id===id);
 if(index<0) return problem(res,404,'データが見つかりません');
 if(req.method==='PUT') {const item=scopeItem(type,await getBody(req),store[type][index]);store[type][index]=item;await save();return send(res,200,{ok:true,item});}
 if(req.method==='DELETE') {store[type].splice(index,1);await save();return send(res,200,{ok:true});}
 return problem(res,405,'対応していない操作です');
}
const MIME={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.txt':'text/plain; charset=utf-8','.json':'application/json; charset=utf-8'};
function staticFile(req,res,url) {
 if(!['GET','HEAD'].includes(req.method)) return problem(res,405,'許可されていません');
 let pathname;
 try {pathname=decodeURIComponent(url.pathname);}catch{return problem(res,400,'不正なURL');}
 const target=path.resolve(PUBLIC,'.'+(pathname==='/'?'/index.html':pathname));
 if(target!==PUBLIC&&!target.startsWith(PUBLIC+path.sep)) return problem(res,403,'アクセスできません');
 fs.stat(target,(err,st)=>{
  if(err||!st.isFile()) return problem(res,404,'ファイルが見つかりません');
  res.writeHead(200,{'Content-Type':MIME[path.extname(target)]||'application/octet-stream','Content-Length':st.size,'Cache-Control':'no-cache, must-revalidate','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin-when-cross-origin','Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; script-src 'self'; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"});
  if(req.method==='HEAD')return res.end();fs.createReadStream(target).pipe(res);
 });
}
http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')) routeApi(req,res,url).catch(err=>{ console.error(err);if(!res.headersSent)problem(res,400,err.message||'リクエストを処理できませんでした'); });
 else staticFile(req,res,url);
}).listen(PORT,HOST,()=>console.log(`[TID 2027] Listening on http://${HOST}:${PORT}${ADMIN_PASSWORD?' (admin enabled)':' (public demo only)'}`));
