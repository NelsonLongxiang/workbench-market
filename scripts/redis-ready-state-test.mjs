/** #351 + #1257 actual Redis lifecycle & health/ready PING probe functions, deterministic event client; no network or database. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
const ts=createRequire(new URL('../web/package.json',import.meta.url))('typescript');
const redisDriver=createRequire(new URL('../server/package.json',import.meta.url))('redis');
const raw=readFileSync('server/src/redis.ts','utf8'),ast=ts.createSourceFile('redis.ts',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const fnNames=['isTimeoutError','isAuthError','classifyRedisError','classifyPingError','recordRedisError','startRedis','redisConfigured','redisHealthy','redisHealthSignal','redisPingProbe','stopRedis'];
const constNames=['REDIS_PING_TIMEOUT_MS','REDIS_AUTH_ERROR_RE','REDIS_CONN_ERROR_CODES'];
const constBody=constNames.map(name=>{const n=ast.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text===name));assert(n,'missing const '+name);return n.getText(ast).replace(/^export /,'');}).join('\n');
const fnBody=fnNames.map(name=>{const n=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(n,'missing fn '+name);return n.getText(ast).replace(/^export /,'');}).join('\n');
let checks=0,failures=0;const check=(name,ok)=>{checks++;if(!ok)failures++;console.log((ok?'PASS ':'FAIL ')+name);};
function fixture(url='synthetic-redis',pingImpl=async()=>'PONG'){
  const client=new EventEmitter();
  client.isReady=false;
  let resolve,reject;
  client.connect=()=>new Promise((a,b)=>{resolve=a;reject=b;});
  client.ping=(...a)=>pingImpl(...a);
  const ctx={redisDriver,resolveUrl:()=>url,createClient:()=>client,console:{log(){},warn(){}},setTimeout,clearTimeout};
  vm.createContext(ctx);
  vm.runInContext('let client=null;let degraded=true;let redisLastError=null;\n'+ts.transpile(constBody+'\n'+fnBody,{target:ts.ScriptTarget.ES2022})+';this.api={startRedis,redisHealthy,redisHealthSignal,redisPingProbe,stopRedis};',ctx);
  ctx.api.startRedis();
  return{client,api:ctx.api,resolve,reject,setPing(fn){pingImpl=fn;}};
}
const f=fixture();check('initial connect pending is degraded',!f.api.redisHealthy());f.client.emit('connect');check('socket connect alone is not ready',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');f.resolve();await new Promise(r=>setImmediate(r));check('initial ready enters hot path',f.api.redisHealthy());f.client.isReady=false;f.client.emit('error',Error('synthetic error'));check('error disables hot path',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('error then ready restores hot path',f.api.redisHealthy());f.client.emit('ready');check('duplicate ready remains healthy',f.api.redisHealthy());f.client.emit('reconnecting');check('reconnecting disables hot path even with stale isReady',!f.api.redisHealthy());f.client.isReady=false;f.client.emit('ready');check('premature ready does not enable unready client',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('real ready after reconnect restores hot path',f.api.redisHealthy());f.client.emit('end');check('end disables hot path even with stale isReady',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('ready after end recovers',f.api.redisHealthy());f.client.emit('error',Error('synthetic'));f.client.emit('error',Error('synthetic'));check('duplicate errors remain degraded',!f.api.redisHealthy());f.client.isReady=false;check('isReady false always prevents hot path',!f.api.redisHealthy());
const fail=fixture();fail.reject(Error('synthetic first connect failure'));await new Promise(r=>setImmediate(r));check('initial failure remains degraded',!fail.api.redisHealthy());fail.client.isReady=true;fail.client.emit('ready');check('later ready can recover first connect failure',fail.api.redisHealthy());
const race=fixture();race.client.isReady=true;race.client.emit('ready');race.client.emit('error',Error('synthetic late error'));race.resolve();await new Promise(r=>setImmediate(r));check('late connect promise cannot undo newer error',!race.api.redisHealthy());const none=fixture(null);check('no configured Redis stays degraded',!none.api.redisHealthy());

// The same client events feed the public snapshot; the route never waits for connect().
const pending=fixture();
const read=()=>pending.api.redisHealthSignal();
check('pending connection returns down immediately without an error',read().redis==='down'&&read().redis_configured&&read().redis_last_error===null);
const syntheticUrl=['redis','://',':','synthetic-pass','@','127.0.0.1:6379'].join('');
const marker='synthetic-private-driver-detail-'+syntheticUrl;
const error=new redisDriver.ConnectionTimeoutError();
error.message=marker; error.stack=marker; error.cause={private:marker};
pending.client.emit('error',error);
const timed=read();
check('driver timeout maps to fixed kind and UTC time',timed.redis==='down'&&timed.redis_last_error?.kind==='timeout'&&Number.isFinite(Date.parse(timed.redis_last_error.at)));
check('snapshot has only allowlisted error fields',Object.keys(timed.redis_last_error??{}).sort().join(',')==='at,kind'&&!JSON.stringify(timed).includes(marker));
pending.reject(new Error(marker)); await new Promise(r=>setImmediate(r));
check('generic rejection cannot overwrite classified timeout',read().redis_last_error?.kind==='timeout');
pending.client.isReady=true; pending.client.emit('ready');
check('recovered client is ok and keeps latest error as history',read().redis==='ok'&&read().redis_last_error?.kind==='timeout');
pending.client.emit('error',new Error('WRONGPASS invalid username-password pair '+marker));
check('auth failure during connection classifies as auth_error without leaking detail',read().redis==='down'&&read().redis_last_error?.kind==='auth_error'&&!JSON.stringify(read()).includes(marker));
pending.client.emit('error',new Error(marker));
check('connection failure is down with generic sanitized category',read().redis==='down'&&read().redis_last_error?.kind==='connection_error'&&!JSON.stringify(read()).includes(marker));
check('optional unconfigured client is distinguished',none.api.redisHealthSignal().redis==='down'&&!none.api.redisHealthSignal().redis_configured&&none.api.redisHealthSignal().redis_last_error===null);
pending.api.stopRedis();
check('stopping clears observer state',read().redis==='down'&&!read().redis_configured&&read().redis_last_error===null);

// #1257: read-only PING probe across unconfigured / ok / auth_error / timeout / connection_error / ping_error
const uncfgProbe=await none.api.redisPingProbe(50);
check('unconfigured probe returns allowlisted unconfigured immediately',Object.keys(uncfgProbe).sort().join(',')==='configured,error,latencyMs,ok'&&uncfgProbe.ok===false&&uncfgProbe.configured===false&&uncfgProbe.latencyMs===null&&uncfgProbe.error==='unconfigured');

const live=fixture(syntheticUrl);
const downProbe=await live.api.redisPingProbe(50);
check('configured but not-ready probe returns connection_error without waiting',downProbe.ok===false&&downProbe.configured===true&&downProbe.latencyMs===null&&downProbe.error==='connection_error');
live.client.emit('error',new Error('NOAUTH Authentication required '+marker));
const connectAuthProbe=await live.api.redisPingProbe(50);
check('configured auth-failed connect probe returns auth_error without leaking secret',connectAuthProbe.ok===false&&connectAuthProbe.configured===true&&connectAuthProbe.error==='auth_error'&&!JSON.stringify(connectAuthProbe).includes(marker));

live.client.isReady=true; live.client.emit('ready');
const okProbe=await live.api.redisPingProbe(50);
check('ready client PONG returns ok=true with numeric latencyMs and null error',Object.keys(okProbe).sort().join(',')==='configured,error,latencyMs,ok'&&okProbe.ok===true&&okProbe.configured===true&&typeof okProbe.latencyMs==='number'&&okProbe.latencyMs>=0&&okProbe.error===null);

live.setPing(async()=>{throw new Error('WRONGPASS invalid password '+marker);});
const pingAuth=await live.api.redisPingProbe(50);
check('PING auth error returns ok=false auth_error without leaking credentials',pingAuth.ok===false&&pingAuth.configured===true&&typeof pingAuth.latencyMs==='number'&&pingAuth.error==='auth_error'&&!JSON.stringify(pingAuth).includes(marker));

live.setPing(()=>new Promise(()=>{}));
const t0=Date.now();
const pingTimeout=await live.api.redisPingProbe(40);
check('hanging PING times out promptly with error=timeout',pingTimeout.ok===false&&pingTimeout.configured===true&&pingTimeout.error==='timeout'&&Date.now()-t0<500);

live.setPing(async()=>'UNEXPECTED');
const pingBadReply=await live.api.redisPingProbe(50);
check('non-PONG reply returns ping_error',pingBadReply.ok===false&&pingBadReply.configured===true&&pingBadReply.error==='ping_error');

live.setPing(async()=>'PONG');

// Exercise the actual route registration and handlers without loading server dependencies.
const routeSource=readFileSync('server/src/routes/health.ts','utf8');
const routeAst=ts.createSourceFile('health.ts',routeSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const route=routeAst.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='registerHealthRoutes');
assert(route);
const neverConnects=fixture();
const ctx={config:{layerfs:true},a2aHealth:()=>({}),identity:()=>({sourceStats:()=>({})}),pageStalls:()=>({}),redisHealthSignal:()=>neverConnects.api.redisHealthSignal(),redisPingProbe:()=>neverConnects.api.redisPingProbe(50)};
vm.createContext(ctx);
vm.runInContext(ts.transpile(route.getText(routeAst).replace('export ',''),{target:ts.ScriptTarget.ES2022})+';this.register=registerHealthRoutes;',ctx);
const handlers=new Map(); let ready='healthy', checksOfLayerFS=0;
ctx.register({get:(path,_decl,handler)=>handlers.set(path,handler),post(){}},{healthBase:()=>({ok:true}),layerfsProbeCached:()=>({status:'unreachable'}),layerfsReadiness:async()=>{checksOfLayerFS++;return ready;},adminRead:()=>false});
async function call(path){let status=200;let body;const res={set(){},vary(){},status(n){status=n;return this;},json(x){body=x;}};await handlers.get(path)({},res);return{status,body};}
const health=await call('/api/health');
check('Redis down leaves HTTP, top-level ok and cached LayerFS alone, exposing redis object',health.status===200&&health.body.ok===true&&health.body.layerfs==='unreachable'&&health.body.redis?.ok===false&&health.body.redis?.error==='connection_error'&&checksOfLayerFS===0);
const good=await call('/api/health/ready'); ready='unhealthy'; const bad=await call('/api/health/ready');
check('readiness returns redis probe on both 200 and 503 while HTTP status stays governed by LayerFS',good.status===200&&good.body.ok===true&&good.body.redis?.ok===false&&good.body.redis?.error==='connection_error'&&bad.status===503&&bad.body.ok===false&&bad.body.redis?.ok===false&&checksOfLayerFS===2);

// When Redis is ready and responds PONG, both /api/health and /api/health/ready return redis.ok=true
neverConnects.client.isReady=true; neverConnects.client.emit('ready'); ready='healthy';
const healthOk=await call('/api/health');
const readyOk=await call('/api/health/ready');
check('Redis healthy PONG surfaces redis.ok=true on both /api/health and /api/health/ready',healthOk.status===200&&healthOk.body.redis?.ok===true&&typeof healthOk.body.redis?.latencyMs==='number'&&readyOk.status===200&&readyOk.body.redis?.ok===true&&typeof readyOk.body.redis?.latencyMs==='number');

console.log(JSON.stringify({checks,failures,networkConnections:0,scope:'actual source functions and controlled client events, not network Redis'}));if(failures)process.exitCode=1;
