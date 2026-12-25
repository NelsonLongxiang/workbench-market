#!/usr/bin/env node
/** 「谁能做什么」页的纯函数单测（web/src/access-view.ts）：状态、范围、期限的说法，待核准卡片，按人排的权限表，矩阵格子，读不到时怎么说。数据都是合成的。 */
import { ACCESS_TABS, CELL_LEGEND, actionProblem, cellLabel, declineReasonOk, grantActorRaw, grantRows, grantsOf, indexPrincipals, kindLabel, matrixOf, newPersonId, pendingGrants, personOptions, principalName, responsibleOf, roleName, roleUsage, rolesOf, scopeLabel, scopeNotYetEffective, scopeEffectOf, sourceProblem, statusLabel, tabFromQuery, termLabel, myRolesOf, summaryDo, OTHERS_ONLY_ADMINS, approvalText, approveState, mayReadAccessAdmin, refusedAccessAdmin, settingsCards, accountsOf, accountTags, accountOrigin, lastLoginLabel, usernameOk, accountsProblem, accountActionProblem, TEMP_PASSWORD_NOTE, passwordFormProblem, hasLocalAccount, localUsernameOf } from '../web/src/access-view.ts';
import { actorLabel } from '../web/src/people.ts';
import * as accessView from '../web/src/access-view.ts';
import * as benchToolNames from '../web/src/bench-tool-names.ts';
import * as reasons from '../web/src/reasons.ts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { groupAccessGrants, grantOrigin, grantCurrentlyActive } from '../web/src/access-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);
const NOW = Date.parse('2026-11-12T12:00:00Z');

ok('页签：人和权限、账号、角色预设三个（以某人的身份看等身份线的接口，先不出现）', J(ACCESS_TABS.map((t) => t.name)) === '["人和权限","账号","角色预设"]');
ok('页签：地址里认得 roles、accounts，其余都当人和权限', tabFromQuery('roles') === 'roles' && tabFromQuery('accounts') === 'accounts' && tabFromQuery('as') === 'people' && tabFromQuery(null) === 'people' && tabFromQuery('toString') === 'people');

// ---- 「账号」页签（站内账号，P4） ----
const acc = (username, more = {}) => ({ username, display_name: '', must_change: false, locked: false, locked_until: null, created_at: 1, created_by: 'cli', updated_at: 1, last_login_at: null, principal: `user:${username}`, principal_status: 'active', pending: false, ...more });
const accounts = accountsOf({ accounts: [acc('zed'), acc('amy', { principal: null, principal_status: null, pending: true, created_by: 'signup' }), acc('bob', { locked: true, must_change: true }), { username: 3 }, null, acc('cat', { principal_status: 'disabled' }), acc('dan', { principal: null, pending: false })] });
ok('账号：形状不对的跳过；没有主体的一律算待核准；待核准在前、其余按用户名', J(accounts.map((a) => a.username)) === '["amy","dan","bob","cat","zed"]' && accounts[1].pending === true && accountsOf(null).length === 0 && accountsOf({ accounts: 'x' }).length === 0);
const tags = (u) => accountTags(accounts.find((a) => a.username === u)).map((t) => t.text).join('、');
ok('账号状态：待核准只标待核准；停用、锁定、要改密码可以同时标；都没有是正常', tags('amy') === '待核准' && tags('cat') === '已停用' && tags('bob') === '已锁定、要改密码' && tags('zed') === '正常');
ok('账号状态的颜色：待核准、锁定是提醒，停用是危险，正常是成功', accountTags(accounts[0])[0].tone === 'warning' && accountTags(accounts.find((a) => a.username === 'cat'))[0].tone === 'danger' && accountTags(accounts.find((a) => a.username === 'zed'))[0].tone === 'success');
ok('谁建的：和「谁给的」同一种写法，名字在前、渠道另列；对不到账号写登录名', J(['signup', 'cli', 'admin-token', 'odoo:jia', 'user:bob', ''].map((c) => accountOrigin(c))) === J([{ name: '自己注册', channel: '' }, { name: '本机命令行', channel: '' }, { name: '管理员', channel: '管理口令' }, { name: 'jia', channel: '历史登录' }, { name: 'bob', channel: '账号' }, { name: '—', channel: '' }]));
ok('谁建的：口令管理员与授予表「谁给的」写法一致', J(accountOrigin('admin-token')) === J(grantOrigin('admin-token', new Map())));
{
  const named = accountsOf({ accounts: [acc('bob', { display_name: '鲍勃', principal: 'user:bob' }), acc('cat', { display_name: '  ', principal: 'user:cat' })] });
  ok('谁建的：站内账号只按主体对到账号才写显示名，显示名为空或对不到写登录名', J(accountOrigin('user:bob', named)) === J({ name: '鲍勃', channel: '账号' }) && J(accountOrigin('user:cat', named)) === J({ name: 'cat', channel: '账号' }) && J(accountOrigin('user:zed', named)) === J({ name: 'zed', channel: '账号' }));
  // 反例：同名的待核准自注册账号自填显示名，不能被安成「谁建的」
  const squat = accountsOf({ accounts: [
    acc('jia', { display_name: '系统管理员', created_by: 'signup', pending: true, principal: null, principal_status: null }),
    acc('zed', { display_name: '冒名', principal: 'user:other' }),
    acc('someone', { created_by: 'odoo:jia' }),
  ] });
  ok('谁建的：历史登录不按用户名对人，同名待核准账号的显示名不进来', J(accountOrigin('odoo:jia', squat)) === J({ name: 'jia', channel: '历史登录' }));
  ok('谁建的：站内账号不按用户名对人，用户名同名但主体不是它的账号不认', J(accountOrigin('user:jia', squat)) === J({ name: 'jia', channel: '账号' }) && J(accountOrigin('user:zed', squat)) === J({ name: 'zed', channel: '账号' }));
}
// 执行真实 AccountsTab JSX 的「谁建的」列回调：守住页面把账号清单传进去、渠道作小字
{
  const ts = createRequire(new URL('../web/package.json', import.meta.url))('typescript');
  const source = readFileSync(new URL('../web/src/pages/access/AccountsTab.tsx', import.meta.url), 'utf8');
  const body = { accounts: [acc('bob', { display_name: '鲍勃', principal: 'user:bob' }), acc('dan', { created_by: 'user:bob', principal: 'user:dan' }), acc('eve', { created_by: 'admin-token', principal: 'user:eve' })] };
  let hook = 0;
  const shownDialogs = [];
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const modules = {
    react: { useState: (initial) => [hook++ === 0 ? { status: 200, body } : initial, () => {}], useEffect() {}, useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '../../components/ReasonPick': { default: 'ReasonPick' }, '../../reasons': reasons, '../../paging': { paging: n => n > 10 },
    antd: Object.fromEntries(['Alert', 'Button', 'Empty', 'Input', 'Popover', 'Skeleton', 'Table', 'Tag', 'Typography'].map((n) => [n, n === 'Typography' ? { Text: 'Text', Paragraph: 'Paragraph' } : n])),
    // 拒绝与重置密码确认框迁到 wm.dialog 后，账号页经这个钩子打开它们
    '../../cordis-shell/ShellContext': { useDialog: (id) => ({ show: (params) => shownDialogs.push([id, params]), close: () => {} }) },
    '../../api': new Proxy({}, { get: () => () => { throw Error('HTTP is outside this fixture'); } }),
    '../../access-view': accessView,
  };
  const exports = {};
  vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }), {
    exports, require: (name) => { if (!(name in modules)) throw Error('unexpected import: ' + name); return modules[name]; },
  });
  const walk = (r) => Array.isArray(r) ? r.flatMap(walk) : r && typeof r === 'object' ? [r, ...walk(r.props?.children)] : [];
  const say = (r) => Array.isArray(r) ? r.map(say).join('') : r && typeof r === 'object' ? say(r.props?.children) : typeof r === 'string' || typeof r === 'number' ? String(r) : '';
  const table = walk(exports.default()).find((n) => n.type === 'Table' && n.props.columns?.some((c) => c.title === '谁建的'));
  const col = table?.props.columns.find((c) => c.title === '谁建的');
  const cell = (u) => col.render(undefined, table.props.dataSource.find((a) => a.username === u));
  ok('账号页实际回调：「谁建的」按主体对到建账号的人写显示名（页面传了账号清单）', say(cell('dan')) === '鲍勃（账号）' && cell('dan').props['data-testid'] === 'acct-origin');
  ok('账号页实际回调：渠道作小字，口令管理员写「管理员（管理口令）」', say(cell('eve')) === '管理员（管理口令）' && walk(cell('eve')).some((n) => n.type === 'small' && n.props.className === 'wm-acc-muted' && say(n) === '（管理口令）'));
  const opsCol = table?.props.columns.find((c) => c.key === 'ops');
  const opsCell = opsCol.render(undefined, table.props.dataSource.find((a) => a.username === 'dan'));
  const resetBtn = walk(opsCell).find((n) => n.props?.['data-testid'] === 'acct-reset');
  resetBtn?.props.onClick();
  ok('账号页实际回调：点「重置密码」经 wm.dialog 打开 account-reset-password，并传入目标用户名与提交回调',
    shownDialogs.length === 1 && shownDialogs[0][0] === 'account-reset-password' && shownDialogs[0][1]?.username === 'dan' && typeof shownDialogs[0][1]?.onConfirm === 'function');
}
ok('最近登录：没登录过、有日期', lastLoginLabel(null) === '还没登录过' && /^\d{4}-\d{2}-\d{2}$/.test(lastLoginLabel(NOW)));
ok('用户名写法和服务端一致', usernameOk('alice') && usernameOk('a.b_c-1') && !usernameOk('A') && !usernameOk('_x') && !usernameOk('a') && !usernameOk('a'.repeat(33)) && !usernameOk('中文'));
ok('账号读不到：401 请先登录、403 只有管理员、404 还没上线、别的稍后再试；读到了没有问题', accountsProblem({ status: 401, body: null }).text.includes('请先登录') && accountsProblem({ status: 403, body: null }).text.includes('只有管理员') && accountsProblem({ status: 404, body: null }).type === 'info' && accountsProblem({ status: 0, body: null }).text.includes('稍后再试') && accountsProblem({ status: 200, body: {} }) === null);
ok('账号操作没办成：服务端写成句子的 error 或 message 照说，代号不露；成功没有问题', accountActionProblem({ status: 409, body: { error: '这个账号已经对接过了' } }) === '这个账号已经对接过了' && accountActionProblem({ status: 403, body: { error: 'grants_cross_origin_denied' } }) === '你的账号现在不能做这一步。' && accountActionProblem({ status: 409, body: { error: 'conflict' } }) === '没办成，稍后再试。' && accountActionProblem({ status: 201, body: {} }) === null);
ok('临时密码的提示说清楚只显示这一次', TEMP_PASSWORD_NOTE.includes('只显示这一次'));
// ---- 本人改密码（用户卡里的「改密码」） ----
const pf = (c, n, f, u = 'alice') => passwordFormProblem(c, n, f, u);
ok('改密码：没填原密码、太短、太长、和用户名一样、和原密码一样、两次不一致都先拦下；合规的放行', pf('', 'Newpass-0001', 'Newpass-0001')?.includes('原密码') && pf('Old-pass-0001', 'short', 'short')?.includes('至少 10 位') && pf('Old-pass-0001', 'x'.repeat(129), 'x'.repeat(129))?.includes('最多') && pf('Old-pass-0001', 'Alice12345x'.slice(0, 5) + 'aaaaa', 'Aliceaaaaa', 'alicea') === null && pf('Old-pass-0001', 'aliceAlice', 'aliceAlice', 'aliceAlice')?.includes('用户名') && pf('Same-pass-001', 'Same-pass-001', 'Same-pass-001')?.includes('原密码一样') && pf('Old-pass-0001', 'Newpass-0001', 'Newpass-0002')?.includes('不一样') && pf('Old-pass-0001', 'Newpass-0001', 'Newpass-0001') === null);
ok('改密码：长度按字符数算（和服务端一样，十个汉字够长）；控制字符不行', pf('Old-pass-0001', '一二三四五六七八九十', '一二三四五六七八九十') === null && pf('Old-pass-0001', 'abc\u0001defghij', 'abc\u0001defghij')?.includes('控制字符'));
// #802 验收发现 2：BMP 以外的字符，按字符数和按 UTF-16 单元不一样。5 个 emoji = 5 个字符（不够 10，要拦）= 10 个 UTF-16 单元（按单元会被放过）
ok('改密码：长度按字符数算，BMP 以外的字符也一样（5 个 emoji 不够长，10 个够）', pf('Old-pass-0001', '😀😁😂🤣😃', '😀😁😂🤣😃')?.includes('至少 10 位') && pf('Old-pass-0001', '😀😁😂🤣😃😄😅😆😉😊', '😀😁😂🤣😃😄😅😆😉😊') === null && pf('Old-pass-0001', '😀'.repeat(128), '😀'.repeat(128)) === null && pf('Old-pass-0001', '😀'.repeat(129), '😀'.repeat(129))?.includes('最多'));
// #802 验收发现 1：预检「不能和用户名一样」用站内用户名（local_username），不拿 login 代替
ok('站内用户名只从 local_username 取：不拿 login 顶替；没有、空、不是字符串都当没有', localUsernameOf({ local_username: 'alice', login: 'feishu-alice' }) === 'alice' && localUsernameOf({ login: 'alice' }) === null && localUsernameOf({ local_username: '' }) === null && localUsernameOf({ local_username: 7 }) === null && localUsernameOf(null) === null);
ok('飞书等方式登录、名下挂着站内账号：拿站内用户名预检，不拿飞书登录名', pf('Old-pass-0001', 'aliceAlice', 'aliceAlice', localUsernameOf({ local_username: 'aliceAlice', login: 'ou_feishu_123' }))?.includes('用户名') && pf('Old-pass-0001', 'ou_feishu_123', 'ou_feishu_123', localUsernameOf({ local_username: 'aliceAlice', login: 'ou_feishu_123' })) === null);
ok('改密码入口：/api/auth/me 说有站内账号（local_account 为 true）才出现', hasLocalAccount({ local_account: true }) && !hasLocalAccount({ local_account: 'true' }) && !hasLocalAccount({}) && !hasLocalAccount(null));

ok('状态：待核准、生效中、草稿、已过期、已收回；颜色跟着', J(['pending', 'active', 'draft', 'expired', 'revoked'].map((s) => statusLabel(s).text)) === '["待核准","生效中","草稿","已过期","已收回"]' && statusLabel('active').tone === 'success' && statusLabel('pending').tone === 'warning');
ok('状态：原型链上的名字不当成状态（toString）', statusLabel('toString').text === 'toString' && statusLabel('toString').tone === 'default');

ok('范围：* 是全部、self 只限自己、工作台和流程说成人话、认不出的原样', scopeLabel('*') === '全部' && scopeLabel('self') === '只限自己' && scopeLabel('bench:12') === '工作台 12' && scopeLabel('sop:purchase') === '流程 purchase' && scopeLabel('domain:nope') === '这一块 nope' && scopeLabel('domain:work', new Map([['work', '事项与对话']])) === '「事项与对话」这一块' && scopeLabel('weird') === 'weird' && scopeLabel('constructor:x') === 'constructor:x');
ok('尚未生效：照服务端的 scope_effect，只有 none 的生效中授予才标；领域、全部都不标；没生效的不标', scopeNotYetEffective({ scope: 'bench:1', status: 'active', scope_effect: 'none' }) && !scopeNotYetEffective({ scope: 'area:fin', status: 'active', scope_effect: 'area' })
  && !scopeNotYetEffective({ scope: '*', status: 'active', scope_effect: 'all' }) && !scopeNotYetEffective({ scope: 'bench:1', status: 'pending', scope_effect: 'none' }));
ok('已生效的 area-lead 只标生效中：不算尚未生效', !scopeNotYetEffective({ scope: 'area:syn-fin', status: 'active', scope_effect: 'area' }));
ok('服务端没带 scope_effect（旧应答）：按「* 才算」，不会因为缺字段放宽', scopeEffectOf({ scope: '*' }) === 'all' && scopeEffectOf({ scope: 'area:x' }) === 'none' && scopeEffectOf({ scope: 'area:x', scope_effect: 'weird' }) === 'none' && scopeNotYetEffective({ scope: 'bench:1', status: 'active' }));
ok('部门范围（清退前留下的）：服务端回 none，生效中的标尚未生效；旧应答里带 dept 的也按 none 算', scopeNotYetEffective({ scope: 'dept:x', status: 'active', scope_effect: 'none' }) && scopeEffectOf({ scope: 'dept:x', scope_effect: 'none' }) === 'none' && scopeNotYetEffective({ scope: 'dept:x', status: 'active', scope_effect: 'none' }));
ok('领域范围：有名字写「「名字」这个领域」，没有写「一个领域」，不露 area: 标识', scopeLabel('area:syn-fin', undefined, '合成利润核算') === '「合成利润核算」这个领域' && scopeLabel('area:syn-fin') === '一个领域');

ok('期限：没有是长期；以后的写到哪天；过了的写已到期', termLabel(null, NOW) === '长期' && termLabel(Date.parse('2026-12-31T12:00:00Z'), NOW) === '到 2026-12-31' && termLabel(Date.parse('2026-11-01T12:00:00Z'), NOW).startsWith('已到期'));

const principals = indexPrincipals({ principals: [
  { id: 'user:alpha', kind: 'person', display_name: '甲', owner: '', status: 'active' },
  { id: 'user:beta', kind: 'person', display_name: '', owner: '', status: 'active' },
  { id: 'seat:robot', kind: 'seat', display_name: '小助', owner: 'user:alpha', status: 'active' },
  { bad: true },
] });
ok('主体：有显示名用显示名，没有就去掉前缀', principalName('user:alpha', principals) === '甲' && principalName('user:beta', principals) === 'beta' && principalName('user:gamma', principals) === 'gamma');
{ // 要指到某个人的地方从名单里点（属主 2026-12-24 的 OA 规范）
  const who = (id, display_name, kind = 'person', status = 'active') => ({ id, kind, display_name, owner: false, status });
  const list = personOptions({ principals: [who('user:b', '乙'), who('user:c', '乙'), who('user:a', '甲'), who('user:x', '停用的', 'person', 'disabled'), who('seat:s', '席位', 'seat')] });
  ok('选人的名单：只有在用的人，写名字；重名的带上标识；名单没读到就是空的', JSON.stringify(list.map((o) => o.value).sort()) === '["user:a","user:b","user:c"]' && list.find((o) => o.value === 'user:a').label === '甲' && list.find((o) => o.value === 'user:b').label === '乙（b）' && personOptions(null).length === 0);
  ok('新建一个人：账号名能当标识就先填好（小写），带冒号、中文、符号的空着让人写', newPersonId('odoo:Zhang.San') === 'zhang.san' && ['oidc:t:u', 'odoo:张三', 'odoo:a@b', 'odoo:', 'x'.repeat(60)].every((x) => newPersonId(x) === ''));
}
ok('主体：形状不对的跳过；应答不是对象按空', principals.size === 3 && indexPrincipals(null).size === 0 && indexPrincipals({ principals: 'x' }).size === 0);
ok('种类：人、AI 员工、工作台、系统、外部节点', J(['person', 'seat', 'app', 'system', 'node'].map(kindLabel)) === '["人","AI 员工","工作台","系统","外部节点"]' && kindLabel('toString') === '');
ok('负责人：人是本人；AI 员工是它挂在谁名下', responsibleOf('user:alpha', principals) === '本人' && responsibleOf('seat:robot', principals) === '甲');
ok('负责人：没挂人的非人主体、名册里查不到的主体写未挂人，不冒充本人；挂的人不在名册时用去前缀的标识',
  responsibleOf('nobody', principals) === '未挂人' && responsibleOf('seat:orphan', indexPrincipals({ principals: [{ id: 'seat:orphan', kind: 'seat', display_name: '孤儿', owner: '', status: 'active' }] })) === '未挂人'
  && responsibleOf('seat:x', indexPrincipals({ principals: [{ id: 'seat:x', kind: 'app', display_name: '台', owner: 'user:gone', status: 'active' }] })) === 'gone');

const withIds = indexPrincipals({ principals: [{ id: 'user:alpha', kind: 'person', display_name: '甲', owner: '', status: 'active', identities: [{ provider: 'odoo', external_id: 'alpha' }] }] });
ok('谁给的：本机命令行；管理员登录对得到人用名字，对不到用登录名；其余交给 people.ts', actorLabel(grantActorRaw('cli'), '') === '本机命令行' && actorLabel(grantActorRaw('odoo:alpha', withIds), '') === '甲' && actorLabel(grantActorRaw('odoo:zed', withIds), '') === 'zed' && actorLabel(grantActorRaw('odoo:alpha'), '') === 'alpha' && actorLabel(grantActorRaw('admin-token'), '') === '管理员');

const g = (id, principal_id, status, more = {}) => ({ id, principal_id, role: 'member', scope: '*', expires_at: null, reason: '', status, created_by: 'cli', approved_by: null, created_at: id, updated_at: id, ...more });
const grants = grantsOf({ grants: [g(1, 'user:beta', 'active'), g(2, 'user:alpha', 'revoked'), g(3, 'user:alpha', 'active', { role: 'admin' }), g(4, 'seat:robot', 'pending', { updated_at: 50 }), g(5, 'user:alpha', 'pending', { updated_at: 10 }), { id: 'x' }] });
ok('授予：形状不对的跳过；应答不是对象按空', grants.length === 5 && grantsOf({ error: 'x' }).length === 0 && grantsOf(null).length === 0);
ok('待核准：只要 pending，先提交的在前', J(pendingGrants(grants).map((x) => x.id)) === '[5,4]');
const every = grantsOf({ grants: ['draft', 'pending', 'active', 'revoked', 'expired', 'toString', ''].map((st, i) => g(i + 1, 'user:alpha', st)) });
ok('待核准的卡片只收待核准：草稿、生效中、已收回、已过期、认不出的状态都不进', J(pendingGrants(every).map((x) => x.status)) === '["pending"]');
const rowsIds = grantRows(grants, principals).map((x) => x.id);
const whoSeq = grantRows(grants, principals).map((x) => x.principal_id);
ok('表：同一个人的行挨在一起（按名字排）', whoSeq.every((w, i) => i === 0 || w === whoSeq[i - 1] || !whoSeq.slice(0, i).includes(w)), J(whoSeq));
ok('表：同一个人按状态排：待核准、生效中…已收回', J(rowsIds.filter((id) => [5, 3, 2].includes(id))) === '[5,3,2]', J(rowsIds));
ok('角色在用：只数生效中的', roleUsage(grants).get('member') === 1 && roleUsage(grants).get('admin') === 1 && !roleUsage(grants).has('nobody'));

const roles = rolesOf({ roles: [{ id: 'owner', name: '属主', platform: true }, { id: 'member', name: '成员' }], custom: [] });
ok('角色名：认得的用名字；读不到角色列表时内置预设用固定名字，别的写「自定义角色」，不露标识', roleName('owner', roles) === '属主' && roleName('ghost', roles) === '自定义角色' && roleName('management', new Map()) === '管理层' && roleName('ai-staff', new Map()) === 'AI 员工' && roleName('constructor', new Map()) === '自定义角色' && rolesOf(null).size === 0);

ok('矩阵格子：全部、范围内、部分、只限自己、不能、没有这类动作', J(CELL_LEGEND.map((c) => cellLabel(c).text)) === '["全部","范围内","部分","只限自己","不能","—"]' && cellLabel('toString').text === '—');
ok('矩阵：形状对才用，不然按读不到', matrixOf({ blocks: [], kinds: [], roles: [] }) !== null && matrixOf({ blocks: [] }) === null && matrixOf(null) === null);

ok('读不到：401 请先登录、403 现在只有管理员能看、404 没上线、其余读不到', sourceProblem('授予', { status: 401 }).text.startsWith('请先登录') && sourceProblem('授予', { status: 403 }).text.includes('现在只有管理员能看') && sourceProblem('授予', { status: 404 }).type === 'info' && sourceProblem('授予', { status: 0 }).text === '读不到授予，稍后再试。' && sourceProblem('授予', { status: 200 }) === null);
ok('核准、不给被拒：服务端给了说法就用它', actionProblem({ status: 403, body: { error: 'owner_required', message: '角色 admin 是管理员级的，只有属主能放行' } }).includes('只有属主') && actionProblem({ status: 200, body: {} }) === null && actionProblem({ status: 500, body: null }) === '没办成，稍后再试。');
ok('不给的理由：去掉空白后 1～500 字', declineReasonOk('不需要') && !declineReasonOk('   ') && !declineReasonOk('长'.repeat(501)));
ok('说法里没有开发用语', [sourceProblem('授予', { status: 403 }).text, sourceProblem('角色', { status: 500 }).text].every((t) => !/接口|字段|暂无数据|待实现/.test(t)));

// 你的权限（非管理员）：/api/auth/me 的本人角色
const me = { authenticated: true, principal: 'user:bing', roles: [{ id: 'member', name: '普通员工', scope: '*', preset: true, expires_at: null }, { id: 'dept-lead', name: '', scope: 'domain:work', expires_at: NOW + 86400000 }, null, { name: '缺 id' }] };
const mine = myRolesOf(me);
ok('你的权限：认出了人才有列表；名字空的用角色键；坏项丢掉', J(mine?.map((r) => r.name)) === '["普通员工","dept-lead"]' && mine[1].scope === 'domain:work' && mine[1].expires_at === NOW + 86400000);
ok('你的权限：没登录、只有口令（principal 为空）、读不到都是 null；认出了人没有角色是空列表', myRolesOf(null) === null && myRolesOf({ authenticated: false, roles: [] }) === null && myRolesOf({ authenticated: true, principal: null, roles: [] }) === null && J(myRolesOf({ authenticated: true, principal: 'user:x', roles: [] })) === '[]');
ok('读不到矩阵时，块的范围也说名字（「事项与对话」这一块）；矩阵给的名字优先；原型链上的名字不当块名', scopeLabel('domain:work') === '「事项与对话」这一块' && scopeLabel('domain:work', new Map([['work', '事项']])) === '「事项」这一块' && scopeLabel('domain:toString') === '这一块 toString');
ok('别人的权限谁能看：一句话', OTHERS_ONLY_ADMINS === '别人的权限现在只有管理员能看。');
ok('能做一格：去掉「能做：」前缀和「；能管：…」', summaryDo('能做：事项与对话（全部）；能管：全景（全部）、关注（全部）') === '事项与对话（全部）' && summaryDo('能做：无') === '无' && summaryDo(undefined) === '');

// 要谁放行：服务端给的 approval_text 原样用；没有这个字段（服务端还没加）就不显示
const rolesWithApproval = rolesOf({ roles: [{ id: 'management', name: '管理层', approval: 'owner', approval_text: '只有属主能放行' }, { id: 'member', name: '普通员工', approval: 'admin', approval_text: '  管理员即可放行 ' }, { id: 'guest', name: '访客' }, { id: 'odd', name: '怪', approval_text: 7 }] });
ok('要谁放行：照服务端的说法原样显示（去掉两头空白）；没有字段、不是字符串、没有这个角色都不显示', approvalText('management', rolesWithApproval) === '只有属主能放行' && approvalText('member', rolesWithApproval) === '管理员即可放行' && approvalText('guest', rolesWithApproval) === null && approvalText('odd', rolesWithApproval) === null && approvalText('nope', rolesWithApproval) === null);

// 核准按钮：照服务端的 can_approve；没这个字段照旧可点
ok('核准按钮：服务端说能 → 可点、不写说法；说不能 → 置灰、写服务端的短说法；说不能却没给说法 → 置灰、写通用的一句；没这个字段 → 照旧可点',
  J(approveState({ can_approve: true, approve_denied_text: null })) === '{"enabled":true,"note":null}'
  && J(approveState({ can_approve: false, approve_denied_text: ' 只有属主能放行 ' })) === '{"enabled":false,"note":"只有属主能放行"}'
  && J(approveState({ can_approve: false, approve_denied_text: null })) === '{"enabled":false,"note":"你现在放行不了这一项"}'
  && J(approveState({})) === '{"enabled":true,"note":null}' && approveState({ can_approve: 'false' }).enabled === true);

// 部门范围不露标识：服务端带了 scope_name 就写名字，没带写「一个部门」；别的范围有名字也用名字
ok('部门范围：有显示名写名字，没有写「一个部门」，都不露 dept: 标识', scopeLabel('dept:trial-dev', undefined, '研发部') === '「研发部」这个部门' && scopeLabel('dept:trial-dev') === '一个部门'
  && scopeLabel('dept:trial-dev', undefined, '  ') === '一个部门' && scopeLabel('dept:x', undefined, 5) === '一个部门' && !scopeLabel('dept:trial-dev').includes('trial-dev'));
ok('别的范围带了显示名就用名字（工作台「…」、「…」这一块）；没带照旧', scopeLabel('bench:12', undefined, '采购台') === '工作台「采购台」' && scopeLabel('domain:work', undefined, '事项') === '「事项」这一块' && scopeLabel('bench:12') === '工作台 12' && scopeLabel('*', undefined, '名字') === '全部');
ok('「你的权限」带上服务端给的范围显示名，没给就不带', myRolesOf({ authenticated: true, principal: 'user:a', roles: [{ id: 'dept-lead', name: '部门负责人', scope: 'dept:d1', scope_name: ' 研发部 ' }, { id: 'member', scope: '*' }] }).map((r) => r.scope_name ?? '-').join() === '研发部,-');
// 四个管理读接口问不问：认出了人、明知没有管理权的不问；页面以管理员身份、有管理类预设或自定义角色、没认出人的照旧问
{
  const me = (roles) => ({ authenticated: true, principal: 'user:x', roles });
  const preset = (id) => ({ id, name: id, scope: '*', preset: true });
  ok('普通员工（没有角色）不问', mayReadAccessAdmin(me([]), false) === false);
  ok('只有不带管理类的内置预设（普通员工、访客、管理层）不问', mayReadAccessAdmin(me([preset('member'), preset('guest'), preset('management')]), false) === false);
  ok('属主、系统管理员预设照旧问', mayReadAccessAdmin(me([preset('member'), preset('owner')]), false) && mayReadAccessAdmin(me([preset('admin')]), false));
  ok('自定义角色（preset 不是 true）照旧问，由服务端判', mayReadAccessAdmin(me([{ id: 'custom-x', name: '自定义', scope: '*', preset: false }]), false) && mayReadAccessAdmin(me([{ id: 'custom-y', scope: '*' }]), false));
  ok('页面以管理员身份工作（口令或站内管理员）照旧问', mayReadAccessAdmin(me([]), true));
  ok('没认出人（没登录、读不到、没有主体、角色不是数组）照旧问', mayReadAccessAdmin(null, false) && mayReadAccessAdmin({ authenticated: false, roles: [] }, false)
    && mayReadAccessAdmin({ authenticated: true, principal: null, roles: [] }, false) && mayReadAccessAdmin({ authenticated: true, principal: 'user:x' }, false));
  // 持自定义角色（比如只有验收权）的人问了才知道没有管理权：主体清单被拒、授予里没有别人的，就当明知没有，看自己的
  const R = (status, body = null) => ({ status, body }), custom = me([{ id: 'custom-x', name: '自定义', scope: 'bench:demo', preset: false }]);
  const mine = { grants: [] }, row = (id, status, can) => ({ id, principal_id: 'user:y', role: 'member', scope: '*', status, can_approve: can }), toAnswer = { grants: [row(8, 'pending', true)] }, others = { grants: [row(8, 'pending', true), row(9, 'active', false)] };
  ok('自定义角色问了被拒、授予是空的或只有轮到他放行的：只看自己的', refusedAccessAdmin(custom, R(403), R(200, mine)) && refusedAccessAdmin(custom, R(403), R(200, toAnswer)));
  ok('问到了主体清单、或授予里有别人的：照旧看整张表', !refusedAccessAdmin(custom, R(200, { principals: [] }), R(200, mine)) && !refusedAccessAdmin(custom, R(403), R(200, others)));
  ok('主体清单只是读失败（500、断网）、授予读不到、没认出人：不当成没有管理权', !refusedAccessAdmin(custom, R(500), R(200, mine)) && !refusedAccessAdmin(custom, R(0), R(200, mine))
    && !refusedAccessAdmin(custom, R(403), R(500)) && !refusedAccessAdmin(null, R(403), R(200, mine)) && !refusedAccessAdmin({ authenticated: false, roles: [] }, R(403), R(200, mine)));
  // 设置页给谁看哪几张卡
  const cards = (roles, admin = false) => { const c = settingsCards(me(roles), admin); return `${c.tokens ? '令牌' : ''}${c.admin ? '管理' : ''}`; };
  ok('设置页：普通员工、管理层、领域负责人、只有自定义角色的人看不到令牌和管理那几张卡', [[], [preset('member')], [preset('management'), preset('area-lead')], [{ id: 'custom-x', preset: false }], [{ id: 'owner', preset: false }]].every((r) => cards(r) === ''));
  ok('设置页：属主两样都看得到；系统管理员、持口令的看得到管理那几张，令牌只有属主', cards([preset('owner')]) === '令牌管理' && cards([preset('admin')]) === '管理' && cards([preset('member')], true) === '管理');
  ok('设置页：没认出人（本机第一次启动、读不到）照旧全给，由服务端判', [null, { authenticated: false, roles: [] }, { authenticated: true, principal: 'user:x' }].every((m) => { const c = settingsCards(m, false); return c.tokens && c.admin; }));
}

// #1093 同人一组，概览不修改授予。
const summaryPeople = indexPrincipals({ principals: [
  { id: 'user:one', kind: 'person', display_name: '同名', status: 'active', identities: [{ provider: 'odoo', external_id: 'one' }] },
  { id: 'user:two', kind: 'person', display_name: '同名', status: 'active' },
  { id: 'user:off', kind: 'person', display_name: '已停用', status: 'disabled' },
  { id: 'seat:a', kind: 'seat', display_name: '合成员工', status: 'active', owner: 'user:one' },
] });
const rawGrant = (id, more = {}) => ({ id, principal_id: 'user:one', role: 'member', scope: '*', status: 'active', expires_at: null, ...more });
const combine = grantsOf({ grants: [rawGrant(1, { role: 'owner' }), rawGrant(2), rawGrant(3, { status: 'revoked' }), rawGrant(4, { status: 'pending' }), rawGrant(5, { principal_id: 'user:two' }), rawGrant(6, { principal_id: 'seat:a' })] });
const grouped = groupAccessGrants(combine, summaryPeople, NOW);
const person = grouped.find(g => g.principal_id === 'user:one');
ok('人员聚合：同人一组，同名不同账号不合并，AI 主体单独一组', grouped.length === 3 && person.grants.length === 4 && grouped.find(g => g.principal_id === 'seat:a').kind === 'seat');
ok('覆盖：长期有效属主全部只在概览覆盖普通员工，原授予记录仍有四条', person.effective.length === 1 && person.effective[0].role === 'owner' && person.covered.get(2) === 1 && person.grants.length === 4 && !person.covered.has(3) && !person.covered.has(4));
const uncovered = (owner, other) => { const rows = grantsOf({ grants: [rawGrant(1, owner), rawGrant(2, other)] }); return groupAccessGrants(rows, summaryPeople, NOW)[0].covered.size === 0; };
ok('覆盖边界：过期、撤销、待核准、局部属主均不能覆盖', ['expired', 'revoked', 'pending', 'draft'].every(status => uncovered({ role: 'owner', status }, {})) && uncovered({ role: 'owner', scope: 'area:x' }, {}) && uncovered({ role: 'owner', expires_at: NOW }, {}));
ok('覆盖边界：临时属主不能覆盖长期或更晚到期的授予', uncovered({ role: 'owner', expires_at: NOW + 100 }, {}) && uncovered({ role: 'owner', expires_at: NOW + 100 }, { expires_at: NOW + 200 }));
ok('覆盖边界：不猜管理层和自定义角色包含关系，不标未生效的范围已覆盖', uncovered({ role: 'management' }, {}) && uncovered({ role: 'owner' }, { role: 'custom-a' }) && uncovered({ role: 'owner' }, { scope: 'bench:x', scope_effect: 'none' }));
ok('属主全部也覆盖已有领域负责人，同一主体原始记录仍保留', !uncovered({ role: 'owner' }, { role: 'area-lead', scope: 'area:x', scope_effect: 'area' }));
ok('停用账号没有当前权限，全部原记录保留', groupAccessGrants(grantsOf({ grants: [rawGrant(1, { principal_id: 'user:off' })] }), summaryPeople, NOW)[0].effective.length === 0);
ok('过期边界：等于当前时刻已过期，待核准、已收回不是当前权限', !grantCurrentlyActive(rawGrant(1, { expires_at: NOW }), NOW) && !grantCurrentlyActive(rawGrant(1, { status: 'pending' }), NOW) && !grantCurrentlyActive(rawGrant(1, { status: 'revoked' }), NOW) && grantCurrentlyActive(rawGrant(1, { expires_at: NOW + 1 }), NOW));
ok('来源：由持久主体取名字，旧标记只作渠道，不按旧登录或同名猜人', J(grantOrigin('user:one', summaryPeople, 'user:one')) === J({ name: '同名', channel: '账号' }) && J(grantOrigin('odoo:one', summaryPeople, 'user:one')) === J({ name: '同名', channel: '历史登录' }) && grantOrigin('odoo:missing', summaryPeople).name === '未记录操作人' && grantOrigin('同名', summaryPeople).channel === '');
ok('来源：迁移、命令行、口令不冒充个人账号', J(['system:migration', 'cli', 'admin-token'].map(v => grantOrigin(v, summaryPeople))) === J([{ name: '系统', channel: '迁移' }, { name: '本机命令行', channel: '' }, { name: '管理员', channel: '管理口令' }]));
// Persisted actor A must not become B after the legacy login is reassigned.
const originPeople = indexPrincipals({ principals: [
  { id: 'user:operator-a', kind: 'person', display_name: '操作甲', status: 'active' },
  { id: 'user:operator-b', kind: 'person', display_name: '当前关联乙', status: 'active', identities: [{ provider: 'odoo', external_id: 'reused' }] },
  { id: 'user:approver-c', kind: 'person', display_name: '核准丙', status: 'active' },
  { id: 'user:recipient', kind: 'person', display_name: '接收人', status: 'active' },
] });
const originGrant = (more = {}) => g(201, 'user:recipient', 'pending', {
  created_by: 'odoo:reused', created_by_principal: 'user:operator-a', ...more,
});
ok('canonical 冲突：持久操作人甲优先，旧登录只提供历史登录渠道',
  J(grantOrigin('odoo:reused', originPeople, 'user:operator-a')) === J({ name: '操作甲', channel: '历史登录' }));
ok('仅 canonical：没有旧标记也能显示持久主体',
  J(grantOrigin(null, originPeople, 'user:operator-a')) === J({ name: '操作甲', channel: '' }));
ok('canonical 不在名册时保留该主体的退化名字，不沿旧登录认成乙',
  grantOrigin('odoo:reused', originPeople, 'user:unlisted').name === 'unlisted');
ok('canonical 缺失、null、空白或坏类型均不从当前登录关联推定历史操作人',
  [undefined, null, '', '  ', 4, {}].every(value => grantOrigin('odoo:reused', originPeople, value).name === '未记录操作人'));
const normalizedOrigins = grantsOf({ grants: [originGrant({ created_by_principal: ' user:operator-a ', approved_by_principal: ' user:approver-c ' }), originGrant({ created_by_principal: '', approved_by_principal: 7 }), originGrant({ created_by_principal: null })] });
ok('grantsOf 归一 canonical 字符串与空值，同时保留旧渠道和其他授予字段',
  normalizedOrigins[0].created_by_principal === 'user:operator-a' && normalizedOrigins[0].approved_by_principal === 'user:approver-c'
  && normalizedOrigins[1].created_by_principal === null && normalizedOrigins[1].approved_by_principal === null
  && normalizedOrigins[2].created_by_principal === null && normalizedOrigins[2].approved_by_principal === null
  && normalizedOrigins[0].created_by === 'odoo:reused' && normalizedOrigins[0].status === 'pending');

// Execute the real Access JSX and column callbacks. Hooks, UI widgets and loaded state are synthetic;
// no HTTP, authentication or permission decision is exercised here.
const ts = createRequire(new URL('../web/package.json', import.meta.url))('typescript');
const accessPageSource = readFileSync(new URL('../web/src/pages/access/Access.tsx', import.meta.url), 'utf8');
function accessPageFixture(limited, grant, source = accessPageSource, extraPrincipals = [], part = 'people') {
  const state = {
    grants: { status: 200, body: { grants: Array.isArray(grant) ? grant : [grant] } },
    principals: { status: 200, body: { principals: [...originPeople.values(), ...extraPrincipals] } },
    roles: { status: 200, body: { roles: [] } }, matrix: { status: 200, body: { blocks: [], kinds: [], roles: [] } },
    limited, me: { authenticated: true, principal: 'user:viewer', roles: [] },
  };
  let hook = 0;
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const modules = {
    react: { useState: initial => { const n = hook++; return [n === 0 ? state : n === 2 ? false : typeof initial === 'function' ? initial() : initial, () => {}]; }, useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }), useSyncExternalStore: (_sub, get) => get() },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-router-dom': { useSearchParams: () => [new URLSearchParams(), () => {}] },
    antd: { ...Object.fromEntries(['Alert', 'Button', 'Modal', 'Skeleton', 'Table', 'Tag'].map(n => [n, n])), App: {}, Empty: Object.assign(() => null, { PRESENTED_IMAGE_SIMPLE: 'simple' }) },
    '../../components/WmPage': { default: 'WmPage' }, '../../components/RelTime': { default: 'RelTime' }, '../../components/Parts': { default: 'Parts', usePart: () => [part, () => {}] }, '../../paging': { paging: n => n > 10 }, '../../components/ReasonPick': { default: 'ReasonPick' }, '../../reasons': reasons, '../../bench-tool-names': benchToolNames, './AccountsTab': { default: 'AccountsTab' },
    // #1108：收回对话框走 wm.dialog 句柄；这里只记录关闭调用
    '../../cordis-shell/ShellContext': { useDialog: () => ({ show: () => {}, close: () => {} }) },
    '../../api': new Proxy({}, { get: () => () => { throw Error('HTTP is outside this fixture'); } }),
    '../../admin-token': { adminActive: () => false, subscribeAdminToken: () => () => {} },
    '../../access-view': accessView,
  };
  const exports = {};
  vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }), {
    exports, URLSearchParams, Date, require: name => { if (!(name in modules)) throw Error('unexpected import: ' + name); return modules[name]; },
  });
  return exports.default();
}
function nodes(root) {
  if (Array.isArray(root)) return root.flatMap(nodes);
  if (!root || typeof root !== 'object') return [];
  return [root, ...nodes(root.props?.children)];
}
function text(root) {
  if (Array.isArray(root)) return root.map(text).join('');
  return root && typeof root === 'object' ? text(root.props?.children) : typeof root === 'string' || typeof root === 'number' ? String(root) : '';
}
for (const limited of [true, false]) {
  const card = nodes(accessPageFixture(limited, originGrant())).find(n => n.type?.name === 'PendingCard');
  ok((limited ? '本人待核准' : '管理员待核准') + '实际 JSX 调用点把 canonical 操作甲和旧渠道传到卡片', card?.props.by === '操作甲（历史登录）');
}
function givenBy(grant) {
  const page = accessPageFixture(false, grant);
  const table = nodes(page).find(n => n.props?.['data-testid'] === 'acc-people-table');
  const group = table.props.dataSource[0];
  const details = table.props.expandable.expandedRowRender(group);
  const history = nodes(details).find(n => n.type === 'Table');
  const column = history.props.columns.find(c => c.title === '谁给的');
  return text(column.render(undefined, history.props.dataSource[0]));
}
ok('谁给的列实际回调：核准 canonical 与核准渠道配对，不用创建人或现关联乙',
  givenBy(originGrant({ status: 'active', approved_by: 'odoo:reused', approved_by_principal: 'user:approver-c' })) === '核准丙（历史登录）');
ok('谁给的列实际回调：只有核准 canonical、没有旧核准标记仍显示核准丙',
  givenBy(originGrant({ status: 'active', approved_by: null, approved_by_principal: 'user:approver-c' })) === '核准丙');
ok('谁给的列实际回调：没有核准记录时退回创建 canonical', givenBy(originGrant()) === '操作甲（历史登录）');
ok('无 canonical 的旧记录明确未知操作人，不从当前旧登录关联认人',
  givenBy(originGrant({ created_by_principal: null, approved_by: 'odoo:reused' })) === '未记录操作人（历史登录）');

// 「其他主体」表的「挂在谁名下」列：执行真实 Access JSX 的列回调
function ownerCell(principalId, extra = []) {
  const page = accessPageFixture(false, originGrant({ principal_id: principalId, status: 'active' }), accessPageSource, extra, 'other');
  const table = nodes(page).find(n => n.props?.['data-testid'] === 'acc-other-table');
  const col = table.props.columns.find(c => c.title === '挂在谁名下');
  return col.render(undefined, table.props.dataSource[0]);
}
const orphanCell = ownerCell('seat:orphan', [{ id: 'seat:orphan', kind: 'seat', display_name: '孤儿', owner: '', status: 'active' }]);
ok('其他主体表：没挂人的 AI 员工写未挂人并用提醒标签，不写成本人',
  orphanCell.type === 'Tag' && text(orphanCell) === '未挂人' && orphanCell.props['data-testid'] === 'acc-other-unowned');
ok('其他主体表：名册里查不到的主体同样写未挂人', text(ownerCell('seat:ghost')) === '未挂人');
ok('其他主体表：挂着人的写那个人的名字，不加提醒标签',
  ownerCell('seat:bot', [{ id: 'seat:bot', kind: 'seat', display_name: '机器人', owner: 'user:operator-a', status: 'active' }]) === '操作甲');

// ---------- #1093：旧授予标「待收口」（迁移补的且被属主覆盖）；部门清退后不再有「领域负责人接替旧部门负责人」 ----------
{
  const { closurePendingOf, isMigrationGrant } = accessView;
  const nowTs = 2_000_000_000_000;
  const rows = [
    g(501, 'user:recipient', 'active', { role: 'owner', scope: '*', scope_effect: 'all', expires_at: null }),
    g(502, 'user:recipient', 'active', { role: 'member', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'system:migration' }),
    g(503, 'user:recipient', 'active', { role: 'member', scope: '*', scope_effect: 'all', expires_at: null, source: 'migration', created_by: 'user:x' }),
    g(504, 'user:recipient', 'active', { role: 'management', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'user:operator-a' }),
    g(505, 'user:recipient', 'revoked', { role: 'member', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'system:migration' }),
    g(506, 'user:recipient', 'active', { role: 'dept-lead', scope: 'dept:s', scope_effect: 'none', expires_at: null }),
  ];
  ok('#1093 待收口：迁移补的按 source 或 system:migration 认，其余不算', isMigrationGrant(rows[1]) && isMigrationGrant(rows[2]) && !isMigrationGrant(rows[3]));
  const [own] = groupAccessGrants(rows, originPeople, nowTs);
  const closing = closurePendingOf(own);
  ok('#1093 待收口：被属主覆盖的迁移授予标待收口；属主覆盖的正当授予、已收回的迁移授予不标',
    closing.get(502) === 'migration' && closing.get(503) === 'migration' && !closing.has(504) && !closing.has(505) && !closing.has(501) && own.covered.has(504));
  const lead = groupAccessGrants([
    g(601, 'user:recipient', 'active', { role: 'area-lead', scope: 'area:s', scope_effect: 'area', expires_at: null }),
    g(602, 'user:recipient', 'active', { role: 'dept-lead', scope: 'dept:s', scope_effect: 'none', expires_at: null }),
    g(603, 'user:recipient', 'active', { role: 'member', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'system:migration' }),
  ], originPeople, nowTs)[0];
  const leadClosing = closurePendingOf(lead);
  ok('#1093 部门清退后不再有「接替」：旧部门负责人授予照常列着、不收起、不标待收口；没有属主覆盖的迁移授予照常生效、不标',
    !('superseded' in lead) && leadClosing.size === 0 && lead.effective.some(x => x.id === 602) && lead.effective.some(x => x.id === 601));

  // 执行真实 Access JSX：折叠行计数与展开后的标签
  const page = accessPageFixture(false, rows);
  const table = nodes(page).find(n => n.props?.['data-testid'] === 'acc-people-table');
  const group = table.props.dataSource.find(x => x.principal_id === 'user:recipient');
  const summaryCell = table.props.columns.find(c => c.key === 'summary').render(undefined, group);
  const count = nodes(summaryCell).find(n => n.props?.['data-testid'] === 'acc-closure-count');
  ok('#1093 折叠行：标出几条旧授予待收口', count?.type === 'Tag' && text(count) === '2 条旧授予待收口');
  const detail = table.props.expandable.expandedRowRender(group);
  const hist = nodes(detail).find(n => n.type === 'Table');
  const note = hist.props.columns.find(c => c.key === 'covered');
  const tagOf = id => nodes(note.render(undefined, hist.props.dataSource.find(x => x.id === id))).filter(n => n.props?.['data-testid'] === 'acc-closure-pending').map(text);
  ok('#1093 展开后：迁移补的写「待收口：迁移补的」，覆盖标签保留；正当授予、已收回不标',
    J(tagOf(502)) === '["待收口：迁移补的"]' && J(tagOf(504)) === '[]' && J(tagOf(505)) === '[]'
    && nodes(note.render(undefined, hist.props.dataSource.find(x => x.id === 502))).some(n => n.props?.['data-testid'] === 'acc-covered'));
  const leadPage = accessPageFixture(false, [
    g(601, 'user:recipient', 'active', { role: 'area-lead', scope: 'area:s', scope_effect: 'area', expires_at: null }),
    g(602, 'user:recipient', 'active', { role: 'dept-lead', scope: 'dept:s', scope_effect: 'none', expires_at: null }),
  ]);
  const leadTable = nodes(leadPage).find(n => n.props?.['data-testid'] === 'acc-people-table');
  const leadHist = nodes(leadTable.props.expandable.expandedRowRender(leadTable.props.dataSource[0])).find(n => n.type === 'Table');
  const leadNote = leadHist.props.columns.find(c => c.key === 'covered').render(undefined, leadHist.props.dataSource.find(x => x.id === 602));
  ok('#1093 展开后：旧部门负责人授予没有接替标签，也不标「待收口」', !nodes(leadNote).some(n => n.props?.['data-testid'] === 'acc-superseded') && nodes(leadNote).filter(n => n.props?.['data-testid'] === 'acc-closure-pending').length === 0);
}

// ---------- #1093：非人主体清单与页头双计数；部门清退后旧部门负责人只剩显示名（接替那几条随功能删了） ----------
{
  const { groupAccessGrants, migrationCloseReason, nonHumanAccessOf, roleName } = accessView;
  const leadPeople = indexPrincipals({ principals: [{ id: 'user:lead-a', kind: 'person', display_name: '负责人甲', status: 'active' }] });
  const nowTs = 2_000_000_000_000;
  const supGrants = [
    g(301, 'user:lead-a', 'active', { role: 'area-lead', scope: 'area:sales', scope_effect: 'area', scope_name: '销售领域', expires_at: null }),
    g(302, 'user:lead-a', 'active', { role: 'dept-lead', scope: 'dept:sales', scope_effect: 'none', scope_name: '销售部', expires_at: null }),
    // 不同范围的旧部门负责人：不能被 area:sales 接替
    g(303, 'user:lead-a', 'active', { role: 'dept-lead', scope: 'dept:ops', scope_effect: 'none', scope_name: '运营部', expires_at: null }),
    // 期限更短的 area-lead 不接替长期 dept-lead
    g(304, 'user:lead-a', 'active', { role: 'area-lead', scope: 'area:fin', scope_effect: 'area', scope_name: '财务领域', expires_at: nowTs + 60_000 }),
    g(305, 'user:lead-a', 'active', { role: 'dept-lead', scope: 'dept:fin', scope_effect: 'none', scope_name: '财务部', expires_at: null }),
    // 已收回的旧部门负责人不标接替
    g(306, 'user:lead-a', 'revoked', { role: 'dept-lead', scope: 'dept:sales', scope_effect: 'none', scope_name: '销售部', expires_at: null }),
  ];
  const [grp] = groupAccessGrants(supGrants, leadPeople, nowTs);
  ok('#1093 部门清退后：旧部门负责人授予（同范围有领域负责人的、不同范围的、领域期限更短的）都照常列在生效里，分组上没有接替',
    !('superseded' in grp) && [301, 302, 303, 304, 305].every(id => grp.effective.some(x => x.id === id)) && !grp.effective.some(x => x.id === 306));
  ok('#1093 旧授予的角色名：dept-lead 预设删了，角色清单里没有它，显示「部门负责人（已清退）」而不是「自定义角色」',
    roleName('dept-lead', new Map()) === '部门负责人（已清退）' && roleName('nope-x', new Map()) === '自定义角色');
  ok('#1093 迁移补的一键收口预设理由带覆盖它的属主授予编号', migrationCloseReason(701) === '迁移补的授予已由属主 · 全部（#701）覆盖，收口');

  // 非人主体解析
  const parsed = nonHumanAccessOf({
    ai_staff: [
      { id: 'mcp:1', session_id: 1, name: '小助', kind: 'seat', responsibility_kind: 'named', status: 'active', responsible_principal: 'user:lead-a', responsible_name: '负责人甲', responsible_active: true, unassigned: false, market_tools: ['workbench_list'], bench_grants: [{ bench: 'demo-app', bench_title: '演示台', tools: ['dataset_query', 'app_odd_list'] }], pending_requests: 1, last_used_at: '' },
      { id: 'mcp:2', session_id: 2, name: '孤儿会话', kind: 'seat', responsibility_kind: 'legacy', status: 'active', responsible_principal: null, responsible_name: null, responsible_active: null, unassigned: true, market_tools: [], bench_grants: [], pending_requests: 0, last_used_at: '' },
    ],
    external_nodes: [{ id: 'node:peer-a', name: 'peer-a', peer_zone: 'peer-a', host: 'peer-a', seat_count: 2, needs_review: false, reported_at: '2030-01-01', responsible_principal: null, responsible_name: null, unassigned: true }],
    counts: { ai_staff: 2, active_ai_staff: 2, external_nodes: 1, other_principals: 0, unassigned: 2 },
  });
  ok('#1093 nonHumanAccessOf 保留 AI 员工、台授权与外部节点', parsed !== null && parsed.ai_staff.length === 2 && parsed.ai_staff[0].bench_grants[0].bench_title === '演示台' && parsed.external_nodes.length === 1);

  // 实际 Access.tsx JSX 渲染核对：旧部门负责人那一行、迁移补的一键收口按钮、非人主体区块与页头计数
  function accessPageFull(grantsList, nonHumanBody, part = 'people') {
    const state = {
      grants: { status: 200, body: { grants: grantsList } },
      principals: { status: 200, body: { principals: [...leadPeople.values()] } },
      roles: { status: 200, body: { roles: [] } },
      matrix: { status: 200, body: { blocks: [], kinds: [], roles: [] } },
      nonHuman: nonHumanBody ? { status: 200, body: nonHumanBody } : { status: 200, body: { ai_staff: [], external_nodes: [], counts: { ai_staff: 0, active_ai_staff: 0, external_nodes: 0, other_principals: 0, unassigned: 0 } } },
      limited: false, me: { authenticated: true, principal: 'user:lead-a', roles: [{ id: 'owner', preset: true }] },
    };
    let hook = 0;
    const jsx = (type, props) => ({ type, props: props ?? {} });
    const modules = {
      react: { useState: initial => { const n = hook++; return [n === 0 ? state : n === 2 ? false : typeof initial === 'function' ? initial() : initial, () => {}]; }, useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }), useSyncExternalStore: (_sub, get) => get() },
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
      'react-router-dom': { useSearchParams: () => [new URLSearchParams(), () => {}] },
      antd: { ...Object.fromEntries(['Alert', 'Button', 'Modal', 'Skeleton', 'Table', 'Tag'].map(n => [n, n])), App: {}, Empty: Object.assign(() => null, { PRESENTED_IMAGE_SIMPLE: 'simple' }) },
      '../../components/WmPage': { default: 'WmPage' }, '../../components/RelTime': { default: 'RelTime' }, '../../components/Parts': { default: 'Parts', usePart: () => [part, () => {}] }, '../../paging': { paging: n => n > 10 }, '../../components/ReasonPick': { default: 'ReasonPick' }, '../../reasons': reasons, '../../bench-tool-names': benchToolNames, './AccountsTab': { default: 'AccountsTab' },
    // #1108：收回对话框走 wm.dialog 句柄；这里只记录关闭调用
    '../../cordis-shell/ShellContext': { useDialog: () => ({ show: () => {}, close: () => {} }) },
      '../../api': new Proxy({}, { get: () => () => { throw Error('HTTP is outside this fixture'); } }),
      // 收回入口按实时管理员状态显示：这组用例验证管理员的展开行
      '../../admin-token': { adminActive: () => true, subscribeAdminToken: () => () => {} },
      '../../access-view': accessView,
    };
    const exports = {};
    vm.runInNewContext(ts.transpile(accessPageSource, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }), {
      exports, URLSearchParams, Date, require: name => { if (!(name in modules)) throw Error('unexpected import: ' + name); return modules[name]; },
    });
    return exports.default();
  }
  const nonHumanBody = { ai_staff: parsed.ai_staff, external_nodes: parsed.external_nodes, counts: parsed.counts };
  const seen = part => nodes(accessPageFull(supGrants.slice(0, 2), nonHumanBody, part));
  const allNodes = seen('people'), tableOf = (list, id) => list.find(n => n.props?.['data-testid'] === id);
  const parts = allNodes.find(n => n.type === 'Parts').props.parts;
  ok('一次看一类：按钮上写着人、AI 员工、外部节点各有几个，没有的那类不出按钮', J(parts.map(x => x.label + ' ' + x.n)) === '["人 1","AI 员工 2","外部节点 1"]', J(parts));
  ok('选「人」时只有人的那张表，别的表不往下堆', ['acc-ai-staff-table', 'acc-external-nodes-table', 'acc-other-table'].every(id => !tableOf(allNodes, id)));
  const pTable = allNodes.find(n => n.props?.['data-testid'] === 'acc-people-table');
  const detailTree = pTable.props.expandable.expandedRowRender(pTable.props.dataSource[0]);
  const detailTable = nodes(detailTree).find(n => n.type === 'Table');
  const noteCol = detailTable.props.columns.find(c => c.key === 'covered');
  const opCol = detailTable.props.columns.find(c => c.key === 'revoke');
  const deptRow = detailTable.props.dataSource.find(x => x.id === 302);
  ok('#1093 Access.tsx 展开行：旧部门负责人授予没有接替标签和待收口，操作是普通的「收回」，没有「收口旧部门负责人」按钮',
    text(noteCol.render(undefined, deptRow)) === '' && text(opCol.render(undefined, deptRow)) === '收回'
    && !nodes(opCol.render(undefined, deptRow)).some(n => n.props?.['data-testid'] === 'acc-close-dept-lead'));
  {
    const migPage = accessPageFull([
      g(701, 'user:lead-a', 'active', { role: 'owner', scope: '*', scope_effect: 'all', expires_at: null }),
      g(702, 'user:lead-a', 'active', { role: 'member', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'system:migration' }),
      g(703, 'user:lead-a', 'active', { role: 'management', scope: '*', scope_effect: 'all', expires_at: null, created_by: 'user:operator-a' }),
    ]);
    const mTable = nodes(migPage).find(n => n.props?.['data-testid'] === 'acc-people-table');
    const mDetail = nodes(mTable.props.expandable.expandedRowRender(mTable.props.dataSource[0])).find(n => n.type === 'Table');
    const mOp = mDetail.props.columns.find(c => c.key === 'revoke');
    const opOf = id => mOp.render(undefined, mDetail.props.dataSource.find(x => x.id === id));
    ok('#1093 Access.tsx 迁移补的待收口授予给一键收口按钮；同被属主覆盖的正当授予仍是普通收回',
      text(opOf(702)) === '一键收口' && opOf(702).props['data-testid'] === 'acc-close-migration'
      && text(opOf(703)) === '收回' && opOf(703).props['data-testid'] === 'acc-revoke');
  }
  const aiTable = tableOf(seen('ai'), 'acc-ai-staff-table'), nodeTable = tableOf(seen('nodes'), 'acc-external-nodes-table');
  ok('#1093 Access.tsx 渲染 AI 员工与外部节点两张表且列名为挂在谁名下',
    aiTable?.props.dataSource.length === 2
    && aiTable.props.columns.some(c => c.title === '挂在谁名下')
    && nodeTable?.props.dataSource.length === 1);
  const colOf = key => aiTable.props.columns.find(c => c.key === key), first = aiTable.props.dataSource[0];
  ok('AI 员工一行一个：市场工具写几种，能用的台写名字，各能做什么放在展开里', text(colOf('market_tools').render(undefined, first)) === '1 种' && text(colOf('bench_grants').render(undefined, first)).startsWith('演示台') && !text(colOf('bench_grants').render(undefined, first)).includes('查数据'));
  const three = { ...first, bench_grants: ['甲台', '乙台', '丙台'].map(bench_title => ({ ...first.bench_grants[0], bench: bench_title, bench_title })) };
  ok('台多的只写头两个和一共几个', text(colOf('bench_grants').render(undefined, three)).startsWith('甲台、乙台 等 3 个台'), text(colOf('bench_grants').render(undefined, three)));
  const benchCell = aiTable.props.expandable.expandedRowRender(first);
  ok('AI 员工能用的市场工具、在台上能做的事都写中文，代号放在悬停里；没收录的照原样写代号', text(benchCell).includes('市场工具：看有哪些工作台') && text(benchCell).includes('演示台：查数据；app_odd_list') && nodes(benchCell).some(n => n.props?.title === 'dataset_query、app_odd_list'), text(benchCell));
  const reported = nodeTable.props.columns.find(c => c.dataIndex === 'reported_at').render('2030-01-01T04:20:03.050Z');
  ok('外部节点最近上报的时间交给 RelTime 写（不把带 T、Z 的原文给人看）', reported.type === 'RelTime' && reported.props.value === '2030-01-01T04:20:03.050Z');
}

console.log(`\naccess-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
