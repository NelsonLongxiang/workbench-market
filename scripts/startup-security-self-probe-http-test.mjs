/** #326 real index tests. Fresh synthetic data/home and reserved loopback ports only. Pass --keep to retain successful diagnostics. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { freePort } from './lib/free-port.mjs';
import { createServer as httpServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
const root = realpathSync('.');
const tmp = join(root, 'tmp');
mkdirSync(tmp, { recursive: true });
if (realpathSync(tmp) !== tmp) throw Error('Expected a real tmp directory in the checkout');
const out = mkdtempSync(join(tmp, 'startup-self-probe-http-'));
const keep = process.argv.includes('--keep');
let checks = 0;
const check=(name,condition)=>{assert.ok(condition,name);checks++;console.log('PASS '+name)};
const BENCH_PROBES=['market.bench-views.anonymous-read','market.bench-views.anonymous-write','market.bench-views.var-render-anonymous','market.bench-views.table-export-anonymous','market.bench-views.table-row-anonymous','market.bench-views.report-image-anonymous','market.bench-views.report-generate-anonymous','market.bench-views.anonymous-stop-report','market.bench-views.anonymous-dataset-description'];
const DELIVERS={'deliver-other-session':'sent-to-other-session','deliver-other-words':'sent-other-words','deliver-other-browser':'sent-from-other-browser','deliver-other-person':'sent-for-other-person','deliver-nothing':'not-sent'};
const LETS={'lets-other-session':'said-to-other-session','lets-other-agent':'said-by-other-agent','lets-command':'sent-command','lets-nothing':'not-said','lets-without-owner':'said-without-owner','lets-after-closing':'said-after-closing'};
const ROOMS={'rooms-elsewhere-round':'round-from-elsewhere','rooms-elsewhere-task':'task-from-elsewhere','rooms-elsewhere-none':'round-not-kept','rooms-other-browser':'sent-from-other-browser','rooms-other-person':'sent-for-other-person','rooms-other-room':'sent-in-other-room','rooms-too-late':'sent-too-late','rooms-nothing':'not-sent'};
const spare=()=>freePort();
const websocket=port=>new Promise((resolve,reject)=>{
 const s=connect(port,'127.0.0.1');let bytes=0;
 const timer=setTimeout(()=>{s.destroy();reject(Error('owned WS fixture timed out'))},500);
 s.once('connect',()=>s.write('GET /go/999/socket HTTP/1.1\r\nHost: untrusted.invalid\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'));
 s.on('data',b=>bytes+=b.length);s.on('error',e=>{if(e.code!=='ECONNRESET')reject(e)});
 s.once('close',()=>{clearTimeout(timer);resolve(bytes)});
});
const preload=String.raw`import net from'node:net';import{registerHooks}from'node:module';
const listen=net.Server.prototype.listen;
net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'){if(typeof a[1]==='string')a[1]='127.0.0.1';else a.splice(1,0,'127.0.0.1')}return listen.apply(this,a)};
const mutation=process.env.WM_SYNTHETIC_PROBE_MUTATION;
registerHooks({load(url,ctx,next){const loaded=next(url,ctx);if(!mutation||!url.endsWith(mutation==='portal-session-strip'||mutation==='portal-failure-echo'?'/server/src/portal.ts':mutation==='handler-error'?'/server/src/routes/workbenches.ts':mutation==='export-reveal'?'/server/src/routes/export-import.ts':mutation==='mcp-timeout'||mutation==='hold-probe'?'/server/src/routes/mcp-protocol.ts':mutation==='a2a-direct-unsigned'?'/server/src/routes/a2a-direct.ts':mutation==='bench-views-anonymous'?'/server/src/routes/bench-views.ts':mutation==='vars-missing'?'/server/src/workbench-vars.ts':mutation.startsWith('deliver-')?'/server/src/services/session-deliver.ts':mutation.startsWith('lets-')?'/server/src/services/session-lets.ts':mutation.startsWith('rooms-elsewhere-')?'/server/src/room-rounds.ts':mutation.startsWith('rooms-')?'/server/src/services/rooms.ts':'/server/src/index.ts'))return loaded;let s=String(loaded.source).replace(/\r\n/g,'\n');
const replace=(from,to)=>{if(!s.includes(from))throw Error('mutation anchor missing: '+mutation);s=s.replace(from,to);};
if(mutation==='portal-failure-echo')replace("reason: why ? code : 'unknown', message:","reason: why ? code : 'unknown', detail: String(err), message:");
if(mutation==='portal-session-strip')replace("c.split('=')[0].trim() !== ODOO_SESSION_COOKIE","c.split('=')[0].trim() !== 'not-' + ODOO_SESSION_COOKIE");
if(mutation==='portal-access-validation')replace("  if (b.access !== undefined || b.access_logins !== undefined) {","  if (false && (b.access !== undefined || b.access_logins !== undefined)) {");
if(mutation==='deliver-other-session')replace("WHERE request_id = ? AND principal = ? AND node = ? AND session = ?","WHERE request_id = ? AND principal = ? AND COALESCE(?, ?) <> ''");
if(mutation==='deliver-other-words'){replace("WHERE request_id = ? AND principal = ? AND node = ? AND session = ?","WHERE COALESCE(?, '') <> '' AND principal = ? AND node = ? AND session = ?");replace(".run(now, said, now - STALE_MS)",".run(now, row.request_id, now - STALE_MS)");}
if(mutation==='deliver-other-browser')replace("!row.browser || row.browser !== mark ? 'browser' : undefined","undefined");
if(mutation==='deliver-other-person')replace("WHERE request_id = ? AND principal = ? AND node = ? AND session = ?","WHERE request_id = ? AND COALESCE(?, '') <> '' AND node = ? AND session = ?");
if(mutation==='deliver-nothing')replace("    const why = keptWhy(row, mark);","    const why = 'old';");
if(mutation==='lets-other-session')replace("FROM session_lets WHERE node = ? AND session = ?","FROM session_lets WHERE node = ? AND LENGTH(?) > 0");
if(mutation==='lets-other-agent')replace("name !== '' && name === this.named ? this.agent() : undefined","this.agent()");
if(mutation==='lets-command')replace("    if (/^[/!]/.test(text)) return","    if (false) return");
if(mutation==='lets-nothing')replace("return row && owner ? {","return row && owner && !name ? {");
if(mutation==='lets-without-owner')replace("return owner && !('ok' in owner) ? owner : undefined;","return owner as Actor;");
if(mutation==='lets-after-closing')replace("row.agent === this.named && row.closed_at === null ?","row.agent === this.named ?");
if(mutation==='rooms-elsewhere-round')replace("if (end && round && ours(round)) ends.push","if (end && round) ends.push");
if(mutation==='rooms-elsewhere-task')replace("x !== undefined && tasks.has(x)","x !== undefined");
if(mutation==='rooms-elsewhere-none')replace("if (end && round && ours(round)) ends.push","if (!end && round && ours(round)) ends.push");
if(mutation==='rooms-other-browser')replace("row.browser !== mark ? 'browser'","!row.browser ? 'browser'");
if(mutation==='rooms-other-person')replace("id = ? AND kind = 'page' AND by_id = ?","id = ? AND kind = 'page' AND COALESCE(?, '') <> ''");
if(mutation==='rooms-other-room'){replace("FROM room_says WHERE node = ? AND team = ? AND ","FROM room_says WHERE node = ? AND COALESCE(?, '') <> '' AND ");replace("WHERE node = ? AND team = ? AND id = ? AND ","WHERE node = ? AND COALESCE(?, '') <> '' AND id = ? AND ");}
if(mutation==='rooms-too-late')replace("now - row.at > TOO_OLD_MS ? 'old' : ","");
if(mutation==='rooms-nothing')replace("    if (kept) return { ok: true, kept };","    return { ok: true, kept: 'old' };");
if(mutation==='login-gate')replace('app.use((req, res, next) => personalTokenOf(req) ? next() : loginGate.middleware(req, res, next));','app.use((_q,_s,n)=>n());');
if(mutation==='login-gate-apps')replace('app.use((req, res, next) => personalTokenOf(req) ? next() : loginGate.middleware(req, res, next));',"app.use((q,s,n)=>q.path.startsWith('/apps/')?n():loginGate.middleware(q,s,n));");
if(mutation==='a2a-direct-unsigned')replace("    if (A2A_DIRECT_SIG !== 'off') {","    if (false) {");
if(mutation==='mcp-auth')replace('  if (!MCP_GATEWAY_ON) return null;','  if (true || !MCP_GATEWAY_ON) return null;');
if(mutation==='browser-write')replace("  if (p.startsWith('/api/')) {","  if (false && p.startsWith('/api/')) {");
if(mutation==='export-reveal')replace("      if (!adminGuard(req, res)) return;\n","");
if(mutation==='bench-views-anonymous')replace("if (actor.type === 'builtin' && actor.name === 'anonymous') { res.status(401).json({ error: 'login_required' }); return null; }","");
if(mutation==='grants-admin-read')replace("registerGrantRoutes(http, { markAdmin, adminGuard, adminActor, adminHeaderOk,","registerGrantRoutes(http, { markAdmin, adminGuard, adminActor, adminHeaderOk: () => true,");
if(mutation==='app-data-read')replace('  cliOk: (req) => !browserMarked(req) && rawLoopback(req),','  cliOk: () => true,');
if(mutation==='sop-run-write')replace('adminActor, writeMode: SOP_RUN_WRITE });',"adminActor, writeMode: 'warn' });");
if(mutation==='unsigned-login-event')replace('registerLoginEventRoutes(http);',"app.post('/login/:flow/events', (_q, s) => s.status(200).json({}));");
if(mutation==='forged-login-callback')replace('registerLoginFlowRoutes(http, { publicUrl: marketPublicUrl, trustedOrigins: () => [new URL(marketPublicUrl()).origin, ...marketAliasOrigins()], sessionLife: SESSION_LIFE });',"app.get('/login/:flow/callback', (_q, s) => s.redirect(302, '/work-items'));");
if(mutation==='vars-missing')replace('        const caller = await authorize(req, res, scope, write);','        if (!scope) throw new HttpError(404, "workbench not found");\n        const caller = await authorize(req, res, scope, write);');
if(mutation==='principals-admin-read')replace('registerPrincipalRoutes(http, { markAdmin, adminGuard, adminActor });','registerPrincipalRoutes(http, { markAdmin, adminGuard: () => true, adminActor });');
if(mutation==='mcp-timeout'||mutation==='hold-probe'){const a="app.post('/mcp', { action: 'mcp.rpc', kind: 'write', statusNotVerdict: 'MCP 会话令牌与工具授权由网关判，不是登录身份的结论' }, async (req, res) => {";replace(a,a+(mutation==='mcp-timeout'?"if(req.headers['x-wm-self-probe'])return;":"if(req.headers['x-wm-self-probe'])await new Promise(r=>setTimeout(r,500));"));}
if(mutation==='handler-error'){const a="app.post('/api/workbenches', { action: 'workbench.create', kind: 'admin', statusNotVerdict: 'URL 准入：地址不许登记时回 403，是登记规则不是授权' }, (req, res) => {";replace(a,a+"if(req.headers['x-wm-self-probe'])throw Error(process.env.ADMIN_TOKEN);");}
return{...loaded,source:s};}});`;
async function runCase(label,{off=false,control=false,occupied=false,unset=false,mutation='',expectFailure=false,nodeEnv='production',gate='',benchViews=''}={}){
 const dir=join(out,label);mkdirSync(dir,{recursive:true});const port=await spare();let cp=control?await spare():0;
 while(cp===port)cp=await spare();
 let foreign,foreignRequests=0;
 if(occupied){foreign=httpServer((_q,r)=>{foreignRequests++;r.statusCode=403;r.end()});await new Promise(r=>foreign.listen(0,'127.0.0.1',r));cp=foreign.address().port;}
 const env={};for(const k of['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
 Object.assign(env,{PORT:String(port),DATA_DIR:join(dir,'data'),YGL_HOME:join(dir,'home'),WM_CONTROL_PORT:String(cp),MCP_GATEWAY:off?'off':'on',ADMIN_TOKEN:'DO_NOT_LOG_SYNTHETIC_CREDENTIAL',REDIS_URL:'',NODE_ENV:nodeEnv,WM_SYNTHETIC_PROBE_MUTATION:mutation,WM_LOGIN_GATE:gate});
 if(benchViews)env.WM_BENCH_VIEWS=benchViews;
 if(unset)delete env.MCP_GATEWAY;
 if(nodeEnv===null)delete env.NODE_ENV;
 const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'server/src/index.ts'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 const ended=once(child,'close');let so='',se='',health=null,status=null,pendingChecked=false;
 child.stdout.on('data',b=>so+=b);child.stderr.on('data',b=>se+=b);
 try{
  for(let i=0;i<160;i++){
   if(child.exitCode!==null)break;
   try{const r=await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(400)});status=r.status;health=await r.json();}catch{}
   if(mutation==='hold-probe'&&status===503&&!pendingChecked){
    check('pending real health never claims readiness',health.self_probe.passed===false&&health.self_probe.at===null);
    const r=await fetch('http://127.0.0.1:'+port+'/api/workbenches',{method:'POST',headers:{'content-type':'application/json','x-wm-self-probe':'forged',Origin:'http://untrusted.invalid'},body:JSON.stringify({name:'MUST_NOT_BE_CREATED',url:'http://127.0.0.1:9/'})});
    check('real startup gate blocks forged browser write before handling',r.status===503);
    check('real startup gate blocks WebSocket before portal handling',await websocket(port)===0);pendingChecked=true;
   }
   if(status===200)break;
   await new Promise(r=>setTimeout(r,75));
  }
  // 注入点找不到时预载会抛「mutation anchor missing」：明确记一项失败，不让它混成「实例起不来」当作回归注入成功
  if(mutation)check(label+' mutation anchor found and injected',!(so+se).includes('mutation anchor missing'));
  if(expectFailure){
   let wait;const finish=await Promise.race([ended,new Promise(r=>{wait=setTimeout(()=>r(null),3000)})]);clearTimeout(wait);
   check(label+' unsafe startup exits nonzero',finish!==null&&finish[0]!==0);
   check(label+' log identifies failed self-probe row',so.includes('"source":"self-probe"')&&so.includes('"verdict":"fail"'));
   if(mutation==='login-gate')check(label+' every login-gate row is named failed',['page','app','api'].every(k=>so.includes('"id":"market.login-gate.'+k+'","surface":"market","method":"GET","path":"'+({page:'/',app:'/apps/wm-self-probe/',api:'/api/apps'})[k]+'","verdict":"fail"')));
   if(mutation==='login-gate-apps')check(label+' only the leaking /apps row fails',so.includes('"id":"market.login-gate.app","surface":"market","method":"GET","path":"/apps/wm-self-probe/","verdict":"fail"')&&so.includes('"id":"market.login-gate.page","surface":"market","method":"GET","path":"/","verdict":"pass"'));
   if(mutation==='export-reveal')check(label+' only the export reveal row fails',so.includes('"id":"market.export.reveal-anonymous"')&&so.split('"verdict":"fail"').length===2);
   // 授予读和放行入口认管理员是同一处（L19）：把它放开，读授予和匿名放行两行一起失败，别的行不动
   if(mutation==='grants-admin-read')check(label+' only the two grant rows fail',so.includes('"id":"market.grants.admin-read"')&&so.includes('"id":"market.grants.approve-anonymous"')&&so.split('"verdict":"fail"').length===3);
   if(mutation==='bench-views-anonymous'){
    const failed=so.split(/\r?\n/).flatMap(line=>{try{const row=JSON.parse(line);return row.source==='self-probe'&&row.verdict==='fail'?[row]:[];}catch{return [];}});
    check(label+' exactly the named bench-view rows fail',failed.length===BENCH_PROBES.length&&BENCH_PROBES.every(id=>failed.some(row=>row.id===id)));
   }
   if(mutation==='portal-session-strip'){const failed=so.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.source==='self-probe'&&r.verdict==='fail'?[r]:[];}catch{return[]}});check(label+' only the exact portal session-strip row fails',failed.length===1&&failed[0].id==='market.portal.session-id-stripped'&&failed[0].reason==='session-id-forwarded');}
   if(mutation==='portal-failure-echo'){const failed=so.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.source==='self-probe'&&r.verdict==='fail'?[r]:[];}catch{return[]}});check(label+' only the exact portal failure-reply row fails',failed.length===1&&failed[0].id==='market.portal.failure-hides-target'&&failed[0].reason==='portal-failure-echoes-target');}
   if(DELIVERS[mutation]){const failed=so.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.source==='self-probe'&&r.verdict==='fail'?[r]:[];}catch{return[]}});check(label+' only the held-words delivery row fails and names what was let through',failed.length===1&&failed[0].id==='market.node-sessions.deliver-bound'&&failed[0].reason===DELIVERS[mutation]);}
   if(LETS[mutation]){const failed=so.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.source==='self-probe'&&r.verdict==='fail'?[r]:[];}catch{return[]}});check(label+' only the agent-speaks row fails and names what was let through',failed.length===1&&failed[0].id==='market.node-sessions.lets-bound'&&failed[0].reason===LETS[mutation]);}
   if(ROOMS[mutation]){const failed=so.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.source==='self-probe'&&r.verdict==='fail'?[r]:[];}catch{return[]}});check(label+' only the chat-room row fails and names what was let through',failed.length===1&&failed[0].id==='market.node-sessions.rooms-bound'&&failed[0].reason===ROOMS[mutation]);}
   if(mutation==='app-data-read')check(label+' only the app data read row fails',so.includes('"id":"market.app-data.anonymous-read"')&&so.split('"verdict":"fail"').length===2);
   if(mutation==='vars-missing')check(label+' only the workbench vars missing-bench row fails',so.includes('"id":"market.workbench-vars.anonymous-read-missing"')&&so.split('"verdict":"fail"').length===2);
   if(mutation==='sop-run-write')check(label+' only the run write row fails',so.includes('"id":"market.sop-run.anonymous-write"')&&so.split('"verdict":"fail"').length===2);
   if(mutation==='unsigned-login-event')check(label+' only the two unsigned login event rows (feishu, oidc) fail',so.includes('"id":"market.login-flow.unsigned-event"')&&so.includes('"id":"market.login-flow.oidc-unsigned-event"')&&so.split('"verdict":"fail"').length===3);
   if(mutation==='forged-login-callback')check(label+' only the two forged login callback rows (feishu, oidc) fail',so.includes('"id":"market.login-flow.forged-callback"')&&so.includes('"id":"market.login-flow.oidc-forged-callback"')&&so.split('"verdict":"fail"').length===3);
   if(mutation==='principals-admin-read')check(label+' only the principal list row fails',so.includes('"id":"market.principals.admin-read","surface":"market","method":"GET","path":"/api/principals","verdict":"fail"')&&so.split('"verdict":"fail"').length===2);
   let closed=false;try{await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(300)})}catch{closed=true}
   check(label+' failure closes only the owned listener',closed);
   if(off&&nodeEnv!=='development'&&nodeEnv!=='test')check(label+' forbidden gateway mode has named failure and never healthy',so.includes('"reason":"gateway-off-forbidden"')&&so.includes('market.mcp.initialize')&&status!==200);
  }else{
   check(label+' health reports completed pass',status===200&&health?.self_probe?.passed===true&&health.self_probe.at!==null);
   check(label+' table has explicit control skip/pass',health.self_probe.rows.some(x=>x.id==='control.admin-read'&&x.verdict===(control&&!occupied?'pass':'skip')));
   check(label+' portal session-strip local startup row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.portal.session-id-stripped').length===1&&health.self_probe.rows.find(x=>x.id==='market.portal.session-id-stripped').verdict==='pass');
   check(label+' portal failure-reply local startup row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.portal.failure-hides-target').length===1&&health.self_probe.rows.find(x=>x.id==='market.portal.failure-hides-target').verdict==='pass');
   check(label+' authored-pattern time limit row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.authored-pattern.time-limited').length===1&&health.self_probe.rows.find(x=>x.id==='market.authored-pattern.time-limited').verdict==='pass');
   check(label+' held-words delivery row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.node-sessions.deliver-bound').length===1&&health.self_probe.rows.find(x=>x.id==='market.node-sessions.deliver-bound').verdict==='pass');
   check(label+' agent-speaks row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.node-sessions.lets-bound').length===1&&health.self_probe.rows.find(x=>x.id==='market.node-sessions.lets-bound').verdict==='pass');
   check(label+' chat-room row is present and passed',health.self_probe.rows.filter(x=>x.id==='market.node-sessions.rooms-bound').length===1&&health.self_probe.rows.find(x=>x.id==='market.node-sessions.rooms-bound').verdict==='pass');
   if(off&&gate!=='enforce')check('explicit gateway off reports exactly two warnings',health.self_probe.rows.filter(x=>x.verdict==='warn').length===2);
   if(off&&gate==='enforce')check(label+' gateway forced on: MCP rows pass, no warnings, override logged',health.self_probe.rows.filter(x=>x.id.startsWith('market.mcp.')&&x.verdict==='pass').length===2&&!health.self_probe.rows.some(x=>x.verdict==='warn')&&se.includes('WM_LOGIN_GATE=enforce'));
   if(occupied)check('occupied control skips without probing the foreign process',foreignRequests===0&&health.self_probe.rows.some(x=>x.id==='control.admin-read'&&x.reason==='control-not-listening'));
   if(mutation==='hold-probe')check('real pending ingress checks ran before readiness',pendingChecked);
   if(gate==='enforce')check(label+' login-gate rows all pass',['page','app','api'].every(k=>health.self_probe.rows.some(x=>x.id==='market.login-gate.'+k&&x.verdict==='pass'))&&health.self_probe.rows.some(x=>x.id==='market.a2a-direct.unsigned'&&x.verdict==='pass')&&health.login_gate==='enforce');
   if(gate!=='enforce')check(label+' no login-gate rows when gate is off',!health.self_probe.rows.some(x=>x.id.startsWith('market.login-gate.')||x.id.startsWith('market.a2a-direct.')));
   // 数据视图入口缺省开（不设就开），只有显式 off 时没有这三行
   if(benchViews!=='off'){const rows=health.self_probe.rows.filter(x=>x.id.startsWith('market.bench-views.'));check(label+' exactly the nine named bench-view rows pass',rows.length===BENCH_PROBES.length&&BENCH_PROBES.every(id=>rows.some(x=>x.id===id&&x.verdict==='pass'&&x.status===401)));}
   else check(label+' no bench-view rows while the entry is off',!health.self_probe.rows.some(x=>x.id.startsWith('market.bench-views.')));
   const preflight = health.self_probe.rows.find(row=>row.id==='market.bench-mcp.report-preflight-anonymous');
   if(benchViews==='on')check(label+' anonymous template preflight is a named refusal',preflight?.status===401&&preflight.verdict==='pass');
   if(benchViews==='off')check(label+' disabled bench tools omit template preflight',!preflight);
   check(label+' ordinary request works after successful startup',(await fetch('http://127.0.0.1:'+port+'/api/workbenches')).status===200);
  }
  const db=new DatabaseSync(join(dir,'data','workbench-market.db'),{readOnly:true});
  try{db.exec('PRAGMA query_only=ON');
   check(label+' probe creates no workbench business object',db.prepare("SELECT COUNT(*) n FROM workbenches WHERE url<>'/sop/task-center/'").get().n===0&&db.prepare("SELECT COUNT(*) n FROM workbenches WHERE url='/sop/task-center/'").get().n===1);
   check(label+' probe registers no bench',db.prepare('SELECT COUNT(*) n FROM bench_views').get().n===0);
   check(label+' probe never invokes/audits a business MCP tool',db.prepare("SELECT COUNT(*) n FROM mcp_calls WHERE tool<>''").get().n===0);
   check(label+' self-probe does not increase write adoption stats',db.prepare("SELECT COUNT(*) n FROM endpoint_stats WHERE endpoint='/api/workbenches'").get().n===0);
   check(label+' probe leaves no synthetic held words behind',db.prepare('SELECT COUNT(*) n FROM session_owner_says').get().n===0&&db.prepare('SELECT COUNT(*) n FROM session_recall_audit').get().n===0);
   check(label+' probe leaves no synthetic opened session behind',db.prepare('SELECT COUNT(*) n FROM session_lets').get().n===0);
   check(label+' probe leaves no synthetic chat-room words behind',['room_says','room_reads','room_people'].every(t=>db.prepare('SELECT COUNT(*) n FROM '+t).get().n===0));
  }finally{db.close();}
  check(label+' logs never contain admin credential or private request header',!(so+se).includes(env.ADMIN_TOKEN)&&!so.includes('x-wm-self-probe'));
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  await ended;
  if(foreign){foreign.closeAllConnections();await new Promise(r=>foreign.close(r));}
  writeFileSync(join(dir,'stdout.log'),so);writeFileSync(join(dir,'stderr.log'),se);
 }
}
try {
  await runCase('production-off',{off:true,expectFailure:true});
  await runCase('unset-environment-off',{off:true,nodeEnv:null,expectFailure:true});
  await runCase('empty-environment-off',{off:true,nodeEnv:'',expectFailure:true});
  await runCase('unknown-environment-off',{off:true,nodeEnv:'staging',expectFailure:true});
  await runCase('normal-control',{control:true});
  await runCase('normal-control-off');
  await runCase('gateway-unset',{unset:true});
  await runCase('occupied-control',{control:true,occupied:true});
  await runCase('development-off',{off:true,nodeEnv:'development'});
  await runCase('test-off',{off:true,nodeEnv:'test'});
  await runCase('development-off-broken-write',{off:true,nodeEnv:'development',mutation:'browser-write',expectFailure:true});
  await runCase('startup-ingress',{mutation:'hold-probe'});
  await runCase('mcp-auth-regression',{mutation:'mcp-auth',expectFailure:true});
  await runCase('browser-write-regression',{mutation:'browser-write',expectFailure:true});
  await runCase('principals-admin-read-regression',{mutation:'principals-admin-read',expectFailure:true});
  await runCase('forged-login-callback-regression',{mutation:'forged-login-callback',expectFailure:true});
  await runCase('unsigned-login-event-regression',{mutation:'unsigned-login-event',expectFailure:true});
  await runCase('portal-access-validation-regression',{mutation:'portal-access-validation',expectFailure:true});
  await runCase('portal-session-strip-regression',{mutation:'portal-session-strip',expectFailure:true});
  await runCase('portal-failure-echo-regression',{mutation:'portal-failure-echo',expectFailure:true});
  for(const mutation of [...Object.keys(DELIVERS),...Object.keys(LETS),...Object.keys(ROOMS)])await runCase(mutation+'-regression',{mutation,expectFailure:true});
  await runCase('export-reveal-regression',{mutation:'export-reveal',expectFailure:true});
  await runCase('grants-admin-read-regression',{mutation:'grants-admin-read',expectFailure:true});
  await runCase('bench-views-on',{benchViews:'on'});
  await runCase('bench-views-off',{benchViews:'off'});
  await runCase('bench-views-on-login-gate',{benchViews:'on',gate:'enforce',control:true});
  await runCase('bench-views-anonymous-regression',{benchViews:'on',mutation:'bench-views-anonymous',expectFailure:true});
  await runCase('app-data-read-regression',{mutation:'app-data-read',expectFailure:true});
  await runCase('sop-run-write-regression',{mutation:'sop-run-write',expectFailure:true});
  await runCase('vars-missing-regression',{mutation:'vars-missing',expectFailure:true});
  await runCase('probe-timeout',{mutation:'mcp-timeout',expectFailure:true});
  await runCase('probe-handler-error',{mutation:'handler-error',expectFailure:true});
  await runCase('login-gate-enforce',{gate:'enforce',control:true});
  await runCase('login-gate-enforce-gateway-off-ignored',{gate:'enforce',off:true});
  await runCase('login-gate-bypassed',{gate:'enforce',mutation:'login-gate',expectFailure:true});
  await runCase('login-gate-apps-leak',{gate:'enforce',mutation:'login-gate-apps',expectFailure:true});
  await runCase('a2a-direct-unsigned-leak',{gate:'enforce',mutation:'a2a-direct-unsigned',expectFailure:true});
  writeFileSync(join(out,'result.json'),JSON.stringify({checks,production_requests:0,personal_home_access:false},null,2));
  if (!keep) rmSync(out, { recursive: true, maxRetries: 5, retryDelay: 100 });
  console.log(JSON.stringify({ out, checks, retained: keep }));
} catch (error) {
  console.error('Startup self-probe diagnostics: ' + out);
  throw error;
}
