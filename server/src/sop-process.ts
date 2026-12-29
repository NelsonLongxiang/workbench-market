/** 各台可在 sop.yaml 同目录声明一张只读流程图。只解析有明确定义的文字和引用，不从步骤正文或顺序猜依赖。 */
export const PROCESS_FILE = 'sop-process.json';

export interface ProcessNode {
  key: string;
  title: string;
  after: string[];
  input: string;
  rule: string;
  output: string;
  owner?: string;
  method?: string;
  pending?: string;
  on_failure?: string;
}

export interface ProcessWork extends ProcessNode {
  business: string[];
}

export interface SopProcess {
  schema_version: 1;
  goal: string;
  note?: string;
  business: ProcessNode[];
  work: ProcessWork[];
}

function invalid(reason: string): never {
  throw new Error(`${PROCESS_FILE}：${reason}`);
}

function object(value: unknown, at: string, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${at} 应为对象`);
  if (Object.keys(value).some(k => !fields.includes(k))) invalid(`${at} 含未支持的字段`);
  return value as Record<string, unknown>;
}

function text(value: unknown, at: string, max = 600) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid(`${at} 应为 1 到 ${max} 个字符`);
  return value.trim();
}

function key(value: unknown, at: string) {
  const k = text(value, at, 128);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(k)) invalid(`${at} 标识不合规`);
  return k;
}

function references(value: unknown, at: string) {
  if (!Array.isArray(value)) invalid(`${at} 需要标识列表`);
  const keys = value.map(v => key(v, at));
  if (new Set(keys).size !== keys.length) invalid(`${at} 重复引用`);
  return keys;
}

/** 同层拓扑分列，保留同一列的声明顺序。工作到业务的对应关系不参与排序。 */
export function processColumns<T extends ProcessNode>(nodes: T[], label: string): T[][] {
  const keys = new Set(nodes.map(n => n.key));
  if (keys.size !== nodes.length) invalid(`${label}有重复的 key`);
  for (const node of nodes) {
    if (node.after.some(k => !keys.has(k))) invalid(`${label} ${node.key} 的前置节点不存在`);
  }
  const done = new Set<string>(), columns: T[][] = [];
  while (done.size < nodes.length) {
    const ready = nodes.filter(n => !done.has(n.key) && n.after.every(k => done.has(k)));
    if (!ready.length) invalid(`${label}存在循环依赖，请检查 ${nodes.find(n => !done.has(n.key))?.key} 的前置关系`);
    columns.push(ready);
    for (const n of ready) done.add(n.key);
  }
  return columns;
}

export function parseSopProcess(source: string, steps: { key: string; title: string }[]): SopProcess {
  if (source.length > 128 * 1024) invalid('流程图超过 128 K 字符');
  let raw: unknown;
  try { raw = JSON.parse(source); } catch { invalid('JSON 格式不正确'); }
  const doc = object(raw, '根节点', ['schema_version', 'goal', 'note', 'business', 'work']);
  if (doc.schema_version !== 1) invalid('schema_version 应为 1');
  const titles = new Map(steps.map(s => [s.key, s.title]));
  const optional = ['owner', 'method', 'pending', 'on_failure'] as const;
  function layer(field: 'business' | 'work') {
    const list = doc[field];
    if (!Array.isArray(list) || !list.length || list.length > 48) invalid(`${field} 应有 1 到 48 个节点`);
    return list.map((value, index) => {
      const at = `${field}[${index}]`;
      const obj = object(value, at, ['key', 'title', 'input', 'rule', 'output', 'after', ...optional, ...(field === 'work' ? ['business'] : [])]);
      const id = key(obj.key, at + '.key');
      if (field === 'work' && !titles.has(id)) invalid(`${at} 找不到本版步骤 ${id}`);
      const node: ProcessNode = {
        key: id,
        title: field === 'work' && obj.title === undefined ? titles.get(id)! : text(obj.title, at + '.title', 80),
        after: references(obj.after, at + '.after'),
        input: text(obj.input, at + '.input'),
        rule: text(obj.rule, at + '.rule'),
        output: text(obj.output, at + '.output'),
      };
      for (const k of optional) if (obj[k] !== undefined) node[k] = text(obj[k], at + '.' + k);
      return { node, obj };
    });
  }
  const business = layer('business').map(({ node }) => node);
  const goals = new Set(business.map(n => n.key));
  const work = layer('work').map(({ node, obj }) => {
    const ids = references(obj.business, node.key + '.business');
    if (!ids.length || ids.some(k => !goals.has(k))) invalid(`${node.key} 需关联已声明的业务节点`);
    return { ...node, business: ids };
  });
  processColumns(business, '业务流程');
  processColumns(work, '工作流程');
  return {
    schema_version: 1, business, work,
    goal: text(doc.goal, 'goal'),
    ...(doc.note === undefined ? {} : { note: text(doc.note, 'note') }),
  };
}
