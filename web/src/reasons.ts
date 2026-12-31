/** 现成的理由和答复：点一下就算写好（属主 2026-12-24 的 OA 产品设计规范：审批意见用预设按钮、原因用标签选择，关键字段不要求打字）。
 *  按动作分组，每组最多五个，写成对方看了就能接着办的话；不写业务内容。要说别的，旁边那一格可以补一句（components/ReasonPick.tsx）。 */
export const REASONS = {
  /** 答席位的提问（它没给选项时） */
  answer: ['可以，按你说的办', '先不办', '换个做法，先给我方案', '再查一下，带上依据'],
  /** 验收打回：席位会照这个改 */
  rework: ['和要求的不一样', '数字不对，再核一遍', '还没做完', '缺依据，带上来源', '看不懂，写明白些'],
  /** 不给权限、收回权限 */
  deny: ['用不到这么大的范围', '用途没写清', '先用只读的', '先问负责人'],
  revoke: ['不再需要了', '给多了', '换岗了', '离职了', '给错人了'],
  /** 停用一个对端节点（它的名片公钥变了） */
  peer: ['指纹对不上', '不认识它', '已经不用了'],
  /** 停用、恢复账号 */
  disable: ['离职了', '长期不用', '账号有异常', '重复的账号'],
  enable: ['停错了', '人回来了', '异常已经处理好'],
  /** 不同意变更申请（回滚、删除台或技能）、团队的提议 */
  change: ['还在用，先留着', '影响太大', '理由没写清', '换个做法'],
  team: ['人选不合适', '先不调整', '信息不对'],
  /** 作废一次执行 */
  void: ['重复开的', '开错了', '不用做了', '换一份重做'],
  /** 数据集：退役、恢复、退回快照、撤销一批写入 */
  retire: ['没人用了', '换成新的那份了', '重复建的', '测试用的'],
  unretire: ['还要用', '退役错了'],
  rollback: ['写错了一批数据', '列改错了', '要重新导一遍'],
  undo: ['写错了数据', '写错了地方', '重复写了一遍'],
  /** 知识树：改一条词条、把它挪到别的枝、标成被取代 */
  entry: ['放错枝了', '重复了', '说得更清楚些', '口径变了', '写错了'],
  /** 提请长一根新枝、不同意长 */
  grow: ['收拢散落的词条', '现有的枝都放不下', '原来那枝太杂了'],
  branch: ['和已有的重复了', '数字没核对', '该挂在别的枝下', '解释没写清'],
  /** 报告的三种立场 */
  agree: ['和我掌握的一致', '依据清楚'],
  dispute: ['数字和来源对不上', '口径不对', '缺依据'],
  supplement: ['还差一部分数据', '少说了影响', '补上怎么做'],
} as const satisfies Record<string, readonly string[]>;

/** 「等你拍板」的一个答法配哪一组；没有配的（填指纹、填主体名）回空，照旧是一格输入 */
export function reasonsFor(source: string, answer: string, key = 'reason'): readonly string[] {
  if (source === 'seat-asks' && answer === 'answer') return REASONS.answer;
  if (source === 'work-items' && answer === 'return') return REASONS.rework;
  if (source === 'change-requests' && answer === 'reject') return REASONS.change;
  if (source === 'a2a-peers' && answer === 'disable') return REASONS.peer;
  if (source === 'knowledge-tree-proposals' && answer === 'reject') return REASONS.branch;
  return answer === 'reject' && (key === 'reason' || key === 'note') ? REASONS.deny : [];
}

/** 报告的立场配哪一组；模板自己加的立场没有现成的 */
export const stanceReasons = (stance: string): readonly string[] => (stance === 'agree' || stance === 'dispute' || stance === 'supplement' ? REASONS[stance] : []);

/** 交出去的那句话：点的几个照清单的次序用「；」连起来，补的那句放最后；不超过 max 个字 */
export function joinReason(options: readonly string[], picks: readonly string[], note: string, max = 500): string {
  return [...options.filter((o) => picks.includes(o)), note.trim()].filter(Boolean).join('；').slice(0, max);
}
