/** #351 actual Redis lifecycle functions, deterministic event client; no network or database. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
const ts=createRequire(new URL('../web/package.json',import.meta.url))('typescript');
const redisDriver=createRequire(new URL('../server/package.json',import.meta.url))('redis');
const raw=readFileSync('server/src/redis.ts','utf8'),ast=ts.createSourceFile('redis.ts',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const body=['recordRedisError','startRedis','redisConfigured','redisHealthy','redisHealthSignal','stopRedis'].map(name=>{const n=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(n);return n.getText(ast).replace('export ','');}).join(String.fromCharCode(10));
let checks=0,failures=0;const check=(name,ok)=>{checks++;if(!ok)failures++;console.log((ok?'PASS ':'FAIL ')+name);};
function fixture(url='synthetic-redis'){const client=new EventEmitter();client.isReady=false;let resolve,reject;client.connect=()=>new Promise((a,b)=>{resolve=a;reject=b;});const ctx={redisDriver,resolveUrl:()=>url,createClient:()=>client,console:{log(){},warn(){}}};vm.createContext(ctx);vm.runInContext('let client=null;let degraded=true;let redisLastError=null;'+ts.transpile(body,{target:ts.ScriptTarget.ES2022})+';this.api={startRedis,redisHealthy,redisHealthSignal,stopRedis};',ctx);ctx.api.startRedis();return{client,api:ctx.api,resolve,reject};}
const f=fixture();check('initial connect pending is degraded',!f.api.redisHealthy());f.client.emit('connect');check('socket connect alone is not ready',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');f.resolve();await new Promise(r=>setImmediate(r));check('initial ready enters hot path',f.api.redisHealthy());f.client.isReady=false;f.client.emit('error',Error('synthetic error'));check('error disables hot path',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('error then ready restores hot path',f.api.redisHealthy());f.client.emit('ready');check('duplicate ready remains healthy',f.api.redisHealthy());f.client.emit('reconnecting');check('reconnecting disables hot path even with stale isReady',!f.api.redisHealthy());f.client.isReady=false;f.client.emit('ready');check('premature ready does not enable unready client',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('real ready after reconnect restores hot path',f.api.redisHealthy());f.client.emit('end');check('end disables hot path even with stale isReady',!f.api.redisHealthy());f.client.isReady=true;f.client.emit('ready');check('ready after end recovers',f.api.redisHealthy());f.client.emit('error',Error('synthetic'));f.client.emit('error',Error('synthetic'));check('duplicate errors remain degraded',!f.api.redisHealthy());f.client.isReady=false;check('isReady false always prevents hot path',!f.api.redisHealthy());
const fail=fixture();fail.reject(Error('synthetic first connect failure'));await new Promise(r=>setImmediate(r));check('initial failure remains degraded',!fail.api.redisHealthy());fail.client.isReady=true;fail.client.emit('ready');check('later ready can recover first connect failure',fail.api.redisHealthy());
const race=fixture();race.client.isReady=true;race.client.emit('ready');race.client.emit('error',Error('synthetic late error'));race.resolve();await new Promise(r=>setImmediate(r));check('late connect promise cannot undo newer error',!race.api.redisHealthy());const none=fixture(null);check('no configured Redis stays degraded',!none.api.redisHealthy());

// The same client events feed the public snapshot; the route never waits for connect().
const pending=fixture();
const read=()=>pending.api.redisHealthSignal();
check('pending connection returns down immediately without an error',read().redis==='down'&&read().redis_configured&&read().redis_last_error===null);
const marker='synthetic-private-driver-detail';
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
pending.client.emit('error',new Error(marker));
check('connection failure is down with generic sanitized category',read().redis==='down'&&read().redis_last_error?.kind==='connection_error'&&!JSON.stringify(read()).includes(marker));
check('optional unconfigured client is distinguished',none.api.redisHealthSignal().redis==='down'&&!none.api.redisHealthSignal().redis_configured&&none.api.redisHealthSignal().redis_last_error===null);
pending.api.stopRedis();
check('stopping clears observer state',read().redis==='down'&&!read().redis_configured&&read().redis_last_error===null);

// Exercise the actual route registration and handlers without loading server dependencies.
const routeSource=readFileSync('server/src/routes/health.ts','utf8');
const routeAst=ts.createSourceFile('health.ts',routeSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const route=routeAst.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='registerHealthRoutes');
assert(route);
const neverConnects=fixture();
const ctx={config:{layerfs:true},a2aHealth:()=>({}),identity:()=>({sourceStats:()=>({})}),redisHealthSignal:()=>neverConnects.api.redisHealthSignal()};
vm.createContext(ctx);
vm.runInContext(ts.transpile(route.getText(routeAst).replace('export ',''),{target:ts.ScriptTarget.ES2022})+';this.register=registerHealthRoutes;',ctx);
const handlers=new Map(); let ready='healthy', checksOfLayerFS=0;
ctx.register({get:(path,_decl,handler)=>handlers.set(path,handler)},{healthBase:()=>({ok:true}),layerfsProbeCached:()=>({status:'unreachable'}),layerfsReadiness:async()=>{checksOfLayerFS++;return ready;},adminRead:()=>false});
async function call(path){let status=200;let body;const res={set(){},vary(){},status(n){status=n;return this;},json(x){body=x;}};await handlers.get(path)({},res);return{status,body};}
const health=await call('/api/health');
check('Redis down leaves HTTP, top-level ok and cached LayerFS alone',health.status===200&&health.body.ok===true&&health.body.layerfs==='unreachable'&&health.body.redis==='down'&&checksOfLayerFS===0);
const good=await call('/api/health/ready'); ready='unhealthy'; const bad=await call('/api/health/ready');
check('readiness remains governed by LayerFS only',good.status===200&&good.body.ok===true&&bad.status===503&&bad.body.ok===false&&!Object.hasOwn(good.body,'redis')&&!Object.hasOwn(bad.body,'redis')&&checksOfLayerFS===2);
console.log(JSON.stringify({checks,failures,networkConnections:0,scope:'actual source functions and controlled client events, not network Redis'}));if(failures)process.exitCode=1;
