/**
 * #1532：变异测试按改动路径选变体。默认全量，只有能确定和身份无关的改动才缩到命中子集。
 *
 * 裁定（issue #1532，统筹代属主定）：
 *   1. 默认全量：分不出类，或碰到共享层（server 核心、身份与权限、数据库迁移、CI 配置自身），一律全量。
 *   2. main 每次合入后全量——所以调用方只在 pull_request 事件下传改动文件，别的事件不传即全量。
 *   3. 本文件与变异脚本的 --help 同步写明「PR 按路径选、main 全量」。
 *
 * 这里只做一件保守的判断，不猜「哪些算身份相关」：
 *   · 改动文件一个都取不到 → 全量（取不到不等于没改）
 *   · 任何一个文件落在共享层（SHARED）→ 全量
 *   · 任何一个文件不在「明确无关」白名单（UNRELATED）里 → 全量（分不出类）
 *   · 每个文件都无关 → 仍然不缩到 0 个：套件脚本本身可能在白名单外被改弱的情况由上一条挡住，
 *     这里返回空清单表示「本次无需跑变体」，调用方按裁定仍跑一遍没改过的副本基线，证明抄一份不会红
 *
 * 判定强度不变：被选中的变体照原样必须变红；这里只决定「这次跑哪些」。
 *
 * 纯函数、无副作用，便于单测与对历史 PR 回放。
 */
import { readFileSync } from 'node:fs';

/** 共享层：碰了就全量。按目录前缀或完整路径匹配。 */
export const SHARED = Object.freeze([
  // server 核心、身份与权限
  'server/src/identity.ts',
  'server/src/roles.ts',
  'server/src/admin-tier.ts',
  'server/src/login-gate.ts',
  'server/src/request-person.ts',
  'server/src/db.ts',
  'server/src/index.ts',
  'server/src/judgment.ts',
  'server/src/judgment-compare.ts',
  'server/src/judgment-builtins.ts',
  'server/src/services/',
  'server/src/routes/',
  'server/src/login-providers/',
  'server/src/superagent/',
  'server/src/net-doctor.ts',
  'server/migrations/',
  // 变异测试与它的套件：规则或套件变了，必须全量重证
  'scripts/identity-',
  'scripts/principal-',
  'scripts/feishu-',
  'scripts/grants-',
  'scripts/judgment-',
  'scripts/role-',
  'scripts/custom-roles-',
  'scripts/system-admin-',
  'scripts/local-accounts-',
  'scripts/session-persistence-',
  'scripts/team-assistant-mark-',
  'scripts/ci-suite',
  'scripts/seat-sessions-',
  'scripts/identity-mutation-scope',
  // CI 配置自身
  '.github/workflows/',
  // 依赖与构建：变体副本把依赖链回仓库，依赖变了结果不可比
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
]);

/**
 * 明确与身份无关的白名单。只有落在这里的才算「能确定和身份无关」；
 * 新增类别需要单独评审并补单测反例，不要为了省时间往里加。
 * 这些目录下的文件改动不会改变任何变体的文件、套件或它们依赖的服务端代码。
 */
export const UNRELATED = Object.freeze([
  'web/',
  'docs/',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  '.gitignore',
  '.editorconfig',
  '.vscode/',
  '.idea/',
  'design-system/',
  'skills/',
]);

function under(file, prefix) {
  return file === prefix || (prefix.endsWith('/') ? file.startsWith(prefix) : file.startsWith(prefix + '/'));
}

/**
 * 选出这次要跑的变体。
 * @param {readonly string[]} changedFiles 改动文件路径（相对仓库根，正斜杠）
 * @param {{ id: string }[]} mutants 全部变体
 * @returns {string[] | null} 变体 id 清单；null 表示全量
 */
export function selectMutantsForChanges(changedFiles, mutants) {
  if (!Array.isArray(changedFiles)) return null; // 取不到改动列表：全量
  // 不悄悄过滤：混进认不出的条目（非字符串）就分不出类，按裁定全量。
  // 空串/纯空白只是清单格式噪音，去掉不算放过任何改动。
  const files = changedFiles.map((f) => (typeof f === 'string' ? f.trim() : f)).filter((f) => f !== '');
  if (files.length === 0 || files.some((f) => typeof f !== 'string')) return null;
  for (const file of files) {
    const normalized = file.replace(/^\.\//, '');
    if (SHARED.some((p) => under(normalized, p))) return null; // 碰共享层：全量
    if (!UNRELATED.some((p) => under(normalized, p))) return null; // 分不出类：全量
  }
  // 每个文件都能确定和身份无关：无需跑变体。返回空清单而不是 null，
  // 让调用方照常跑「没改过的副本」基线（裁定第 1 条的底线：抄一份本身不能红）。
  return [];
}

/** 读改动清单文件（NUL 分隔）；读不到、为空都返回 null，调用方据此全量。 */
export function readChangedFiles(path) {
  try {
    const text = readFileSync(path, 'utf8');
    if (!text.endsWith('\0')) return null;
    const files = text.slice(0, -1).split('\0');
    return files.length === 0 ? null : files;
  } catch {
    return null;
  }
}
