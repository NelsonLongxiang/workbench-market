/**
 * 数据视图的 MCP 工具（docs/data-views.md 第十节 3b）：纯数据，只有名字、说明、类别和参数的样子。
 * 怎么授予、怎么执行在 services/bench-mcp.ts。这个文件不引用库，mcp-tools.ts 和快照脚本都能直接引。
 *
 * 这些工具都**必须限定到台**：授予按「会话 × 台 × 工具」记，读也一样；不带台的授予不存在。
 */
import { RECORDS_LIMITS, VIEW_DOC_CONTRACT } from './bench-views.ts';
import { CURRENCY_RE, MAX_FRACTION_DIGITS, UNIT_DIVISORS } from './value-format.ts';

type Schema = Record<string, unknown>;
export interface BenchToolDef { name: string; description: string; category: 'read' | 'write'; benchScoped: true; inputSchema: Schema }

const BENCH = { type: 'string', description: '台的标识' };
/**
 * 数字显示格式（度量的 format，写法同数据集列的 format）：机器契约写出已知键、类型、界限和互斥，取自 value-format.ts 的同一份常量（#1198 评审 R1）。
 * 服务端 columnNumberSpec 是权威；percent 为 true、currency、unit 三者至多一个。
 */
const NUMBER_FORMAT: Schema = {
  type: 'object', additionalProperties: false,
  description: '显示格式，写法同数据集列的 format（如 { "decimals": 1 }）；写了盖过从原列沿用的。percent 为 true、currency、unit 三者至多一个',
  properties: {
    decimals: { type: 'integer', minimum: 0, maximum: MAX_FRACTION_DIGITS, description: '固定小数位' },
    thousands: { type: 'boolean', description: '千分位（缺省是）' },
    percent: { type: 'boolean', description: '值 ×100 加 %' },
    currency: { type: 'string', pattern: CURRENCY_RE.source, description: '币种，三个大写字母' },
    unit: { type: 'string', enum: Object.keys(UNIT_DIVISORS), description: '单位' },
  },
  not: { anyOf: [
    { required: ['currency', 'unit'] },
    { required: ['percent', 'currency'], properties: { percent: { const: true } } },
    { required: ['percent', 'unit'], properties: { percent: { const: true } } },
  ] },
};
const DATASET = { type: 'string', description: '数据集名' };
const NOTE = { type: 'string', description: '一句说明' };
const IDEM = { type: 'string', description: '幂等键：8～128 个可见 ASCII 字符。超时、断线后带同一个键重发，不会写两遍' };
const obj = (properties: Schema, required: string[]): Schema => ({ type: 'object', properties: { bench: BENCH, ...properties }, required: ['bench', ...required], additionalProperties: false });
const tool = (name: string, category: 'read' | 'write', description: string, inputSchema: Schema): BenchToolDef => ({ name, category, description: `[数据视图·必须限定到台] ${description}`, benchScoped: true, inputSchema });
const rows = (what: string, canRollback = false, more: Schema = {}) => obj({
  dataset: DATASET, rows: { type: 'array', description: what, items: { type: 'object' } }, ...more, idempotency_key: IDEM, note: NOTE,
  ...(canRollback ? { rollback: { type: 'boolean', description: '设为 true 为普通小数据集在本次写入前留快照，超预算整批拒绝。默认不留。' } } : {}),
}, ['dataset', 'rows']);

const SKILL = '完整写法和例子见技能 wm-data-views（references/query.md）';
/** 一条筛选条件（filter 和度量的 where 共用同一套写法，#1118 第 1 项） */
const FILTER_ITEM: Schema = {
    type: 'object', additionalProperties: false, required: ['col', 'op'],
    properties: {
      col: { type: 'string', description: '列名' },
      op: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'in', 'is_null', 'not_null', 'is_blank', 'contains', 'prefix'], description: '比较符：= != > >= < <= 比大小；in 是「在这几个值里」（值放 values）；is_null / not_null 判空（不用 value）；is_blank 没填（不用 value：NULL，或文本列里只有空白；查缺用它）；contains 文本包含；prefix 开头是（文本、日期、时间列，比如按月筛日期列：prefix 2026-01）' },
      value: { description: '比较的值；写成 $名字 引用 params 里的值（没给就这条不生效）' },
      values: { type: 'array', description: 'op 为 in 时的取值，1～200 个' },
    },
  };
/** 查询描述的样子：键、比较符、聚合函数全列出来，席位不用猜（和 bench-query.ts 的 planQuery 一致） */
const QUERY: Schema = {
  type: 'object',
  description: `查询描述（不写 SQL）。不写 group、measures 是明细查询；写了是聚合查询。${SKILL}`,
  properties: {
    dataset: { type: 'string', description: '数据集名（必填）' },
    select: { type: 'array', items: { type: 'string' }, description: '明细查询要哪些列；不写是全部列。和 group、measures 不能同时写' },
    filter: {
      type: 'array', description: '筛选条件，最多 20 条，全部满足才算（AND）',
      items: FILTER_ITEM,
    },
    group: {
      type: 'array', description: '按哪些列分组。一项写列名；或写分段 { col, as, bucket: [边界…], labels?, label? }：整数、小数列按边界切段（<a、a–b、≥z），输出说法列 as 和排序序号列 <as>_order，空值单独一组排最后',
      items: { anyOf: [{ type: 'string' }, {
        type: 'object', additionalProperties: false, required: ['col', 'as', 'bucket'],
        properties: {
          col: { type: 'string', description: '整数或小数列' },
          as: { type: 'string', description: '分段说法的列名（小写字母开头）；序号列是 <as>_order' },
          bucket: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 20, description: '严格递增的边界' },
          labels: { type: 'array', items: { type: 'string' }, description: '每段的说法，个数是边界数加 1；不写按边界生成' },
          label: { type: 'string', description: '显示名' },
        },
      }] },
    },
    measures: {
      type: 'array', description: '聚合，最多 12 项，一次一起算。查一张表每列缺多少就一列写一项 { as, fn: "count", where: [{ col, op: "is_blank" }] }，不用一列查一次',
      items: {
        type: 'object', additionalProperties: false, required: ['fn', 'as'],
        properties: {
          fn: { type: 'string', enum: ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'], description: 'count 不写 col 就是数行数（COUNT(*)），写了 col 是数这一列不为空的行；count_distinct 数不同的值；sum、avg 只用于整数和小数列' },
          col: { type: 'string', description: '对哪一列算（count 可以不写）' },
          as: { type: 'string', description: '结果列的别名（必填，小写字母开头）' },
          label: { type: 'string', description: '显示名' },
          where: { type: 'array', items: FILTER_ITEM, description: '只对满足这些条件的行算（写法同 filter，可引用 $参数）：比如条件计数 { fn: "count", where: [...] }' },
          format: NUMBER_FORMAT,
        },
      },
    },
    sort: {
      type: 'array', description: '排序，最多 8 项。聚合查询只能按输出列（分组列和别名）排；不写时聚合按分组列升序、明细按写入次序',
      items: { type: 'object', additionalProperties: false, required: ['col'], properties: { col: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'], description: '缺省 asc' } } },
    },
    limit: { type: 'integer', minimum: 1, maximum: 5000, description: '最多返回几行，缺省 200' },
    offset: { type: 'integer', minimum: 0, description: '跳过前几行' },
    current_only: { type: 'boolean', description: '只取每条更正链上最新的那行（只用于公共区带来源列的数据集；那种数据集还能读来源列 _area、_task、_batch、_grant、_upstream、_supersedes 和行号 _row）' },
  },
  required: ['dataset'], additionalProperties: false,
};
/** 数据集定义的样子 */
const DEFINITION: Schema = {
  type: 'object', description: `数据集定义（给完整的新定义）。${SKILL.replace('query.md', 'datasets.md')}`, required: ['name', 'columns'], additionalProperties: false,
  properties: {
    name: { type: 'string', description: '数据集名：小写字母开头，只含小写字母、数字、下划线' },
    title: { type: 'string' },
    description: { type: 'string', maxLength: 1000, description: '#1287 数据集说明：用途（回答什么问题、给谁看）、来源（哪个系统/哪次导入、从哪个台复制）、口径（关键列怎么算、边界与排除）、维护方（谁负责增改、多久一次）。一段话，≤1000 字。**更新时省略这个字段表示不改**（已写的说明保留、不涨版本）；要清空就显式给空串。新建不写就是空串' },
    key: { type: 'array', items: { type: 'string' }, description: '主键列' },
    columns: {
      type: 'array', items: {
        type: 'object', required: ['name', 'type'], additionalProperties: false,
        properties: {
          name: { type: 'string' }, type: { type: 'string', enum: ['text', 'integer', 'decimal', 'date', 'datetime', 'boolean'] }, label: { type: 'string', description: '显示名' }, required: { type: 'boolean' },
          values: { type: 'object', additionalProperties: { type: 'string' }, description: '取值说明：「取值: 意思」，比如 { "ok": "正常", "bad": "异常" }。看数的人和席位靠它知道每个取值的业务意思' },
          auto: { type: 'boolean', description: '主键由服务端分配：只用于唯一的整数主键列。追加时不给这一列，按现有最大值往上数，应答的 ids 是分配到的号' },
          ref: {
            type: 'object', additionalProperties: false, required: ['dataset', 'column'],
            description: '#1247 写前引用守卫：这一列的值必须指到同一台另一份数据集里的一行，并可要求那一行满足若干等值条件。不合规整批拒绝（409），details 点名第几行哪一列。不写就不核',
            properties: {
              dataset: { type: 'string', description: '目标数据集名' },
              column: { type: 'string', description: '目标列名（要在目标数据集的列定义里存在）' },
              require: { type: 'object', additionalProperties: { type: 'string' }, description: '那一行还得满足的等值条件：「列名: 值」，最多 8 项' },
              group: { type: 'string', description: '同组标识：同一组里的几个引用列必须落到同一行（比如「规格」与「发送许可」都指同一份规格那一行）。同组必须指同一个数据集、用同一组 require' },
            },
          },
        },
      },
    },
  },
};

/** #763 view_put 的 doc 参数：块类型、必填、上限全部从 bench-views.ts 的 VIEW_DOC_CONTRACT 生成（同一份来源）；字段语义见各分支描述与技能。服务端校验是权威，这份描述不许比它松——scripts/bench-view-contract-test.mjs 钉住同构。 */
const TONE_RULES: Schema = { type: 'array', maxItems: 2, description: '按值着色，最多 2 条：{ col, op, value, tone }，tone 只有 danger / warning / success', items: { type: 'object' } };
/** #1118 第 1 项 1b：柱状图、下拉也收 value_labels（写法同表格）。机器契约写出完整形状与静态界限，取自 VIEW_DOC_CONTRACT.valueLabels（校验同一份，#1198 评审 R1）；
 *  键是不是查询输出列、筛选字段名，要看运行时的查询，仍由服务端核 */
const VLL = VIEW_DOC_CONTRACT.valueLabels;
const LABEL_TEXT: Schema = { type: 'string', minLength: 1, maxLength: VLL.textMax, pattern: '\\S', description: `1～${VLL.textMax} 个字符（按 Unicode 字符计，emoji 算 1 个），不能全是空白` };
const AXIS_LABELS: Schema = {
  type: 'object', maxProperties: VLL.columnsMax,
  description: '列名（下拉是字段名）→ 取值 → 说法（一段文字，或 { text, tone }）；页面照说法显示，分组和选中的值仍是原值',
  additionalProperties: {
    type: 'object', minProperties: 1, maxProperties: VLL.valuesMax, propertyNames: { maxLength: VLL.valueMax },
    additionalProperties: { oneOf: [
      LABEL_TEXT,
      { type: 'object', additionalProperties: false, required: ['text'], properties: { text: LABEL_TEXT, tone: { type: 'string', enum: [...VLL.tones] } } },
    ] },
  },
};
/** 记录卡链接两种写法（#1118）：来源网址 { col, label } 或台内跳转 { view, params?, label }，二者必须且只能取其一（additionalProperties 禁另一写法的键）；params 项数取契约常量 */
const RECORD_LINK_BRANCHES: Schema[] = [
  { type: 'object', required: ['col', 'label'], additionalProperties: false, properties: { col: { type: 'string', description: '来源网址写法：值是网址的文本列（只认 http(s)）' }, label: { type: 'string', minLength: 1, maxLength: RECORDS_LIMITS.linkLabel, description: '卡片上显示的字（12 字以内），比如「查看依据」「看明细」' } } },
  { type: 'object', required: ['view', 'label'], additionalProperties: false, properties: { view: { type: 'string', description: '台内跳转写法：本视图描述里另一份视图的 key' }, params: { type: 'object', minProperties: 1, maxProperties: RECORDS_LIMITS.linkParams, additionalProperties: { type: 'string' }, description: '台内跳转带的筛选：目标视图筛选栏字段名 → 本块查询的输出列（取这一行的值）' }, label: { type: 'string', minLength: 1, maxLength: RECORDS_LIMITS.linkLabel, description: '卡片上显示的字（12 字以内），比如「查看依据」「看明细」' } } },
];
const BLOCK_BRANCH_PROPS: Record<string, Record<string, Schema>> = {
  'filter-bar': { value_labels: AXIS_LABELS, fields: { type: 'array', minItems: 1, maxItems: VIEW_DOC_CONTRACT.filterFieldsMax, description: '筛选字段 { name, kind: month/date/select/search, label?, default?, options? }；查询里用 $名字 引用；只有 select 给 options（一组文本或 { value, label }（可混用），或 { dataset, col }）', items: { type: 'object' } } },
  stat: { query: QUERY, value: { description: '查询的一个输出列；或本台引用 { var: 键名 }（此时不写 query）' }, unit: { type: 'string', description: '单位（12 字以内）' }, tone_rules: TONE_RULES },
  table: { query: QUERY, columns: { type: 'array', items: { type: 'string' }, description: '显示哪些输出列（不写是全部）' }, editable: { type: 'array', items: { type: 'string' }, minItems: 1, description: '人在页面上点一下就能改的列名（不能是主键或自增列；查询的输出里要带上主键列）' }, page_size: { type: 'integer', minimum: 5, maximum: 200 }, value_labels: { type: 'object', description: '列名 → 取值 → 说法（一段文字，或 { text, tone }）' }, column_labels: { type: 'object', description: '列名 → 说明名；每列要有说明名（或数据集列定义里的 label）' } },
  records: { query: QUERY, title_col: { type: 'string', description: '卡片标题列' }, badges: { type: 'array', maxItems: 3, items: { type: 'string' }, description: '0～3 列，显示成徽标（说法走 value_labels）' }, fields: { type: 'array', maxItems: 8, items: { type: 'string' }, description: '主要字段，0～8 列，一直可见' }, details: { type: 'array', maxItems: 12, items: { type: 'string' }, description: '次要字段，0～12 列，收在「展开」里' }, date_col: { type: 'string', description: '日期或时间列' }, links: { type: 'array', maxItems: 3, items: { oneOf: RECORD_LINK_BRANCHES }, description: '链接：来源网址 { col, label }，或跳到本台另一份视图并带上这一行的筛选 { view, params?, label }；卡片上只显示 label、不露网址' }, page_size: { type: 'integer', minimum: 5, maximum: 200 }, value_labels: { type: 'object', description: '列名 → 取值 → 说法（一段文字，或 { text, tone }）' }, column_labels: { type: 'object', description: '列名 → 说明名；每列要有说明名（或数据集列定义里的 label）' }, empty_text: { type: 'string', description: '没有记录时的说法（32 字以内）' } },
  bar: { query: QUERY, value_labels: AXIS_LABELS, x: { type: 'string', description: '分类列' }, y: { type: 'array', items: { type: 'string' }, description: '1～12 个数值列' }, series: { type: 'string', description: '拆系列的列（不和多个 y 同用）' }, stacked: { type: 'boolean' }, horizontal: { type: 'boolean' }, tone_rules: TONE_RULES },
  line: { query: QUERY, x: { type: 'string', description: '横轴列（通常是时间）' }, y: { type: 'array', items: { type: 'string' }, description: '1～12 个数值列' }, series: { type: 'string', description: '拆系列的列（不和多个 y 同用）' }, area: { type: 'boolean' } },
  pie: { query: QUERY, label: { type: 'string', description: '分类列' }, value: { type: 'string', description: '数值列' }, donut: { type: 'boolean' } },
  progress: { query: QUERY, value: { description: '数值输出列，或本台引用 { var: 键名 }' }, total: { description: '数值输出列、大于 0 的数字，或本台引用 { var: 键名 }' } },
  dag: { query: QUERY, id_col: { type: 'string', description: '任务编号列（文本或整数，主键）' }, label_col: { type: 'string', description: '任务名称列' }, deps_col: { type: 'string', description: '依赖列（文本）：逗号分隔前置编号，a 必需、?a 可选、a|b 任一' }, role_col: { type: 'string', description: '角色列（文本）：start 起点、end 主线终点、branch_end 支线终点，其余留空' }, status_col: { type: 'string', description: '状态列' }, done_values: { type: 'array', maxItems: 20, items: { type: 'string' }, description: '算完成的状态值，缺省 ["done"]' }, progress_col: { type: 'string', description: '进度列（0～100 的数值）' }, source_col: { type: 'string', description: '来源列（科技树节点键、工单号、链接）' }, group_col: { type: 'string', description: '分组列，按组分泳道' }, detail_cols: { type: 'array', maxItems: 12, items: { type: 'string' }, description: '点开任务时显示的 1～12 列' }, direction: { type: 'string', enum: ['LR', 'TB'], description: '从左到右（缺省）或从上到下' }, value_labels: { type: 'object', description: '列名 → 取值 → 说法（一段文字，或 { text, tone }）' }, column_labels: { type: 'object', description: '列名 → 说明名' } },
  gantt: { query: QUERY, id_col: { type: 'string', description: '任务编号列（文本或整数，主键）' }, label_col: { type: 'string', description: '任务名称列' }, start_col: { type: 'string', description: '开始（日期或日期时间列，数据集里须为必填列）' }, end_col: { type: 'string', description: '截止（日期或日期时间列，数据集里须为必填列）' }, deps_col: { type: 'string', description: '依赖列（文本，可选）：逗号分隔前置编号，写法同任务图；给了就画箭头' }, role_col: { type: 'string', description: '角色列（文本，可选）：end、branch_end 的条尾画标记' }, status_col: { type: 'string', description: '状态列' }, done_values: { type: 'array', maxItems: 20, items: { type: 'string' }, description: '算完成的状态值，缺省 ["done"]' }, progress_col: { type: 'string', description: '进度列（0～100 的数值），画成条内填充' }, group_col: { type: 'string', description: '分组列，按组排' }, detail_cols: { type: 'array', maxItems: 12, items: { type: 'string' }, description: '点开任务时显示的 1～12 列' }, value_labels: { type: 'object', description: '列名 → 取值 → 说法（一段文字，或 { text, tone }）' }, column_labels: { type: 'object', description: '列名 → 说明名' } },
  flow: { query: QUERY, id_col: { type: 'string', description: '任务编号列（文本或整数，主键）' }, label_col: { type: 'string', description: '任务名称列' }, deps_col: { type: 'string', description: '依赖列（文本）：逗号分隔前置编号，a 必需、?a 可选、a|b 任一' }, role_col: { type: 'string', description: '角色列（文本）：start 起点、end 主线终点、branch_end 支线终点，其余留空' }, status_col: { type: 'string', description: '状态列' }, done_values: { type: 'array', maxItems: 20, items: { type: 'string' }, description: '算完成的状态值，缺省 ["done"]' }, progress_col: { type: 'string', description: '进度列（0～100 的数值）' }, source_col: { type: 'string', description: '来源列（科技树节点键、工单号、链接）' }, group_col: { type: 'string', description: '分组列，按组分泳道' }, detail_cols: { type: 'array', maxItems: 12, items: { type: 'string' }, description: '点开任务时显示的 1～12 列' }, direction: { type: 'string', enum: ['LR', 'TB'], description: '从左到右（缺省）或从上到下' }, value_labels: { type: 'object', description: '列名 → 取值 → 说法（一段文字，或 { text, tone }）' }, column_labels: { type: 'object', description: '列名 → 说明名' }, shape_col: { type: 'string', description: '形状列（文本，可选）：step 步骤、decision 判断（画成菱形）；起点、终点由角色列定' } },
  form: { dataset: { type: 'string', description: '直接写数据集（表单没有 query）' }, fields: { type: 'array', items: { type: 'string' }, description: '列名；数据集的必填列都要在里面' }, submit_label: { type: 'string', description: '提交按钮的字（16 字以内）' } },
};
const BLOCK_ONEOF: Schema[] = Object.entries(VIEW_DOC_CONTRACT.blocks).map(([t, c]) => {
  const extra = BLOCK_BRANCH_PROPS[t];
  if (!extra) throw new Error(`view_put 契约缺 ${t} 的字段说明`);
  const props: Record<string, Schema> = {};
  for (const k of c.keys) {
    if (k === 'type') props.type = { type: 'string', enum: [t] };
    else if (k === 'key') props.key = { type: 'string', pattern: VIEW_DOC_CONTRACT.viewKeyPattern, description: '可选持久块key，同一视图内唯一；已绑定块用此key在移动后保持同一取数身份。不要改已有key。' };
    else if (k === 'report_only') props.report_only = { type: 'boolean', description: '可选，设为 true 表示该块仅供报告取数：前台默认隐藏，报告绑定/生成与 MCP 照常可读；有台管理权的人可切换「显示全部」核对' };
    else if (k === 'title') props.title = { type: 'string', description: '标题（64 字以内）' };
    else if (k === 'span') props.span = { type: 'integer', minimum: 1, maximum: 12, description: '12 栏网格里占几栏' };
    else { const p = extra[k]; if (!p) throw new Error(`view_put 契约 ${t}.${k} 缺字段说明`); props[k] = p; }
  }
  return { type: 'object', additionalProperties: false, required: [...c.required], description: c.note, properties: props };
});
/**
 * 视图描述的完整 JSON Schema（块类型、必填、上限、各字段说明），从 VIEW_DOC_CONTRACT 生成，和服务端校验同一来源。
 * 不放进 view_put 的工具定义：它一份就占全部工具定义的四成，每个拿到 view_put 的会话一开局都要整段装进上下文。
 * 改放技能 wm-data-views 的 references/view-doc-schema.json（scripts/gen-view-doc-schema.mjs 生成，
 * scripts/bench-view-contract-test.mjs 核对技能里的文件和这里一字不差），要写视图的会话按需去读。
 */
export const VIEW_DOC_SCHEMA: Schema = {
  type: 'object', additionalProperties: false, required: ['title', 'views'],
  description: `视图描述：顶层 title + views（1～${VIEW_DOC_CONTRACT.maxViews} 份视图）。${SKILL.replace('query.md', 'views.md')}；服务端按同一契约校验（输出列、$参数、数据集引用都查），不合格整份拒收、不产生新版本`,
  properties: {
    title: { type: 'string', description: `总标题（${VIEW_DOC_CONTRACT.titleMax} 字以内）` },
    views: { type: 'array', minItems: 1, maxItems: VIEW_DOC_CONTRACT.maxViews, items: {
      type: 'object', additionalProperties: false, required: ['key', 'title', 'blocks'],
      properties: {
        key: { type: 'string', pattern: VIEW_DOC_CONTRACT.viewKeyPattern, description: '视图键：小写字母开头，只含小写字母、数字、连字符，≤32 字符；不重复' },
        title: { type: 'string', description: `视图标题（${VIEW_DOC_CONTRACT.viewTitleMax} 字以内）` },
        blocks: { type: 'array', maxItems: VIEW_DOC_CONTRACT.maxBlocks, description: '组件（按顺序渲染）', items: { type: 'object', oneOf: BLOCK_ONEOF } },
        report_only: { type: 'boolean', description: '可选，设为 true 表示整份页签仅供报告取数：前台页签栏默认隐藏，报告绑定/生成与 MCP 照常可读；有台管理权的人可切换「显示全部」核对' },
      },
    } },
  },
};

/** view_put 的 doc 参数只给最小形状：完整契约按需读技能里的那份 schema（见 VIEW_DOC_SCHEMA） */
const VIEW_DOC_MIN: Schema = {
  type: 'object', required: ['title', 'views'],
  description: `视图描述：{ title, views: [{ key, title, blocks: [组件…] }] }，最多 ${VIEW_DOC_CONTRACT.maxViews} 份视图、每份最多 ${VIEW_DOC_CONTRACT.maxBlocks} 个组件；组件类型 ${Object.keys(VIEW_DOC_CONTRACT.blocks).join(' / ')}。`
    + '每种组件有哪些键、哪些必填、上限多少，完整的机器可读契约在技能 wm-data-views 的 references/view-doc-schema.json（写法和例子见 references/views.md）；先读它再写',
  properties: { title: { type: 'string' }, views: { type: 'array', minItems: 1, maxItems: VIEW_DOC_CONTRACT.maxViews, items: { type: 'object' } } },
};

export const BENCH_TOOL_DEFS: BenchToolDef[] = [
  tool('dataset_list', 'read', '这个台有哪些数据集：列定义（含显示名和取值说明 values——某个取值是什么业务意思看这里）、主键、行数、占多少字节、上次谁在什么时候改的。只要其中一个就写 dataset：大的台整份清单有一百多 KB', obj({ dataset: { type: 'string', description: '只回这一个数据集的定义；不写就回全部' } }, [])),
  tool('dataset_query', 'read', `按查询描述读一个数据集（筛选、分组、聚合、排序；不写 SQL）。例：1 月各区域 result 为 bad 的行数——{ dataset, filter: [{ col: "day", op: "prefix", value: "2026-01" }, { col: "result", op: "=", value: "bad" }], group: ["region"], measures: [{ fn: "count", as: "n" }], sort: [{ col: "n", dir: "desc" }] }。${SKILL}`, obj({ query: QUERY, params: { type: 'object', description: '查询描述里 $名字 的取值' } }, ['query'])),
  tool('dataset_snapshots', 'read', '列出一个数据集现有的快照', obj({ dataset: DATASET }, ['dataset'])),
  tool('view_get', 'read', '读视图描述：不写 version 读现在生效的那一版', obj({ version: { type: 'integer', minimum: 1 } }, [])),
  tool('view_versions', 'read', '视图描述的版本清单', obj({}, [])),
  tool('view_diff', 'read', '两版视图描述差在哪', obj({ a: { type: 'integer', minimum: 1 }, b: { type: 'integer', minimum: 1 } }, ['a', 'b'])),
  tool('dataset_define', 'write', '建数据集，或者改它的列（给完整的新定义：columns 写全部要留的列，不能只写新加的）。要删有数据的列，把列名写进 drop_columns。建新的之前先看 dataset_list 里有没有装同一种东西的：只差月份、批次或站点的，写进同一张、用一列区分（和已有的列几乎一样时，应答的 similar 会点名）。列可以带取值说明 values；唯一的整数主键可以设 auto 由服务端分配；数据集说明写 description（用途/来源/口径/维护方），可以不写', obj({ definition: DEFINITION, drop_columns: { type: 'array', items: { type: 'string' }, description: '要删掉的列名。columns 里少写了有数据的列、又没在这里点名，整份不存；点了名就删，删前自动留快照' }, note: NOTE }, ['definition'])),
  tool('dataset_replace', 'write', '整份替换一个数据集的行（给全部行，每一列都带上）；替换前的那一份自动留作快照。原来有值的列、这一份里一个值都没有，多半是漏带了，整份不换；这次确实都空，把列名写进 empty_columns', rows('全部行，每一列都带上', false, { empty_columns: { type: 'array', items: { type: 'string' }, description: '这次确实整列都空的列名：点了名就照换，换之前自动留快照' } })),
  tool('dataset_upsert', 'write', '按主键更新：有的改、没有的加', rows('要更新或新增的行', true)),
  tool('dataset_append', 'write', '追加行；主键和已有的行撞了整批拒收。主键列设了 auto 的数据集，行里不给主键，由服务端按现有最大值往上数，应答的 ids 是分配到的号（不要自己查最大值再加一：两个席位同时写会撞）。重放同一个幂等键时 duplicate 为 true、inserted 为 0', rows('要追加的行', true)),
  tool('dataset_delete_rows', 'write', '按主键删行；删之前自动留快照', obj({ dataset: DATASET, keys: { type: 'array', description: '只含主键列的对象的数组', items: { type: 'object' } }, idempotency_key: IDEM, note: NOTE }, ['dataset', 'keys'])),
  tool('dataset_drop', 'write', '删除一个数据集，腾出数据集名额。默认只能删 0 行的空集（#1439）；有数据的集要由属主在市场页确认——页面签发一张带当前行数的短时确认票，把票放进 confirm_token 才能删，光复述行数不算确认（行数 dataset_list 查得到）。删前自动留快照（应答给快照号和原定义）；要恢复就按原定义重新 dataset_define 同名数据集，再 dataset_restore 那份快照。现行视图或报告绑定还引用它时拒绝', obj({ dataset: DATASET, confirm_token: { type: 'string', description: '有数据的集要删时，放属主在市场页「数据集」页确认后签发的确认票；空集不用给。票只能用一次，5 分钟内有效' }, note: NOTE }, ['dataset'])),
  tool('dataset_purge', 'write', '物理清理一个已退役的数据集（#1015）：只对退役态放行；退役满保留期（WM_RETIRE_PURGE_AFTER_MS，未配置则本工具永远拒绝）才能清理。删前自动留快照，回滚方式与 dataset_drop 相同', obj({ dataset: DATASET, confirm_name: { type: 'string', description: '复述要清理的数据集名（与 dataset 相同）' }, reason: { type: 'string', description: '清理理由（500 字以内，必填，写进持久回执）' }, note: NOTE }, ['dataset', 'confirm_name', 'reason'])),
  tool('dataset_snapshot', 'write', '手工留一份快照', obj({ dataset: DATASET, note: NOTE }, ['dataset'])),
  tool('dataset_restore', 'write', '把数据集退回到某一份快照', obj({ snapshot_id: { type: 'integer', minimum: 1 }, note: NOTE }, ['snapshot_id'])),
  tool('view_put', 'write', '保存视图描述：产生一个新版本并立即生效。服务端按契约校验（块类型、必填、上限、输出列、$参数、数据集引用都查），不合格整份拒收、不产生新版本，错误里点名是哪一处', obj({ doc: VIEW_DOC_MIN, base: { type: 'integer', minimum: 0, description: '你是基于第几版改的；还没有版本时给 0' }, note: NOTE }, ['doc', 'base', 'note'])),
  tool('view_rollback', 'write', '让旧版本重新生效（只移指针，不丢版本）', obj({ to: { type: 'integer', minimum: 1 }, base: { type: 'integer', minimum: 1, description: '你看到的生效版本' }, note: NOTE }, ['to', 'base', 'note'])),
  // 报告的写入保留原入口。生成前可读本台已绑定的维度、模板与绑定。
  // 经 MCP 生成、回应的，产出方、回应者记这个会话、记 AI
  tool('report_list', 'read', '这个台上的报告清单（不带正文），可按维度、事物筛；superseded_by 是被哪一份更正了', obj({
    dimension: { type: 'string', description: '报告维度的标识' }, subject: { type: 'string', description: '事物：种类:标识，比如 item:123' }, limit: { type: 'integer', minimum: 1, maximum: 200 },
  }, [])),
  tool('report_get', 'read', '读一份报告：冻结的成品、来源（视图版本、哈希、行数）、论断（各带回应和有没有未处理的反驳）、对整份报告的回应、验收声明', obj({ id: { type: 'integer', minimum: 1 } }, ['id'])),
  tool('report_generate', 'write', '按这个台对维度的绑定生成并冻结一份报告：服务端取数、核模板、核论断；来源和产出方由服务端填，不要自己给。取不全、列类型不合、论断不合模板都拒', obj({
    dimension: { type: 'string', description: '报告维度的标识' }, subject: { type: 'string', description: '事物：种类:标识，比如 item:123' },
    inputs: { type: 'object', description: '{ parameters: { 参数名: 值 }, fields: { 文字字段名: 值 } }，照模板声明的写', properties: { parameters: { type: 'object' }, fields: { type: 'object' } } },
    claims: { type: 'array', description: '论断：[{ kind, text, basis?: [{ slot, key: [行键的值…] }] }]，类别和条数照模板', items: { type: 'object' } },
    supersedes: { type: 'integer', minimum: 1, description: '更正哪一份（同维度、同事物、还没被更正过的那份）' },
    dry_run: { type: 'boolean', description: '试算：照常取数、校验、冻结图片，只返回样稿，不写库、不占编号、不进清单' },
  }, ['dimension', 'subject', 'inputs', 'claims'])),
  tool('report_dimension_get', 'read', '读本台已绑定的报告维度及模板版本清单，含生效版本', obj({ dimension: { type: 'string' } }, ['dimension'])),
  tool('report_template_get', 'read', '读本台已绑定维度的模板正文和摘要；省略 version 时取生效版', obj({ dimension: { type: 'string' }, version: { type: 'integer', minimum: 1, maximum: 999999999 } }, ['dimension'])),
  tool('report_binding_get', 'read', '读本台对这个维度的最新绑定，含模板版本、数据槽和停用原因', obj({ dimension: { type: 'string' } }, ['dimension'])),
  tool('report_respond', 'write', '对一份报告的一条论断表态：认可、反驳或补充，理由必填；claim_key 不写是对整份报告。改主意就带 supersedes 接自己上一条', obj({
    id: { type: 'integer', minimum: 1, description: '报告编号' }, claim_key: { type: 'string', description: '论断编号，比如 conclusion-1' },
    stance: { type: 'string', enum: ['agree', 'dispute', 'supplement'] }, reason: { type: 'string', description: '理由（1～4000 字）' },
    supersedes: { type: 'integer', minimum: 1, description: '你上一条回应的编号（改主意时）' },
  }, ['id', 'stance', 'reason'])),
  tool('image_ingest', 'write', '图片入库（#1114）：核对 PNG/JPEG/WebP、大小（≤5MB）、像素（≤4000 万）、真解码与 sha256 后经服务端转存本机图库并回读核验，返回可直接填进 image 列的 relative_path、sha256、bytes、width、height；同一 sha256 重复入库幂等返回已有路径。不带 content_base64 且图库尚未存过时发一张短时上传票（用 PUT /api/mcp-rest/uploads/<票> 直传原始字节）；也可以直接用 REST multipart POST /api/mcp-rest/benches/<台>/images', obj({
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$', description: '图片原始字节的 sha256（64 位小写十六进制，必填）' },
    size: { type: 'integer', minimum: 1, maximum: 5 * 1024 * 1024, description: '原始字节数（不带 content_base64 申请上传票时必填，≤5MB）' },
    filename: { type: 'string', description: '可选的建议文件名（仅影响新路径后缀，如 photo.png）' },
    content_base64: { type: 'string', description: '可选：直接内联图片 base64；省略时走上传票直传（同一 sha256 已入库时直接幂等返回，无需再传）' },
  }, ['sha256'])),
];
export const REPORT_PREFLIGHT_TOOLS: ReadonlySet<string> = new Set(['report_dimension_get', 'report_template_get', 'report_binding_get']);
export const BENCH_TOOL_NAMES: ReadonlySet<string> = new Set(BENCH_TOOL_DEFS.map((t) => t.name));
/** 授予里台的写法：工具@bench:<台的标识> */
export const BENCH_GRANT_RE = /^([a-z_]{3,40})@bench:([a-z0-9][a-z0-9-]{0,63})$/;
export const benchGrant = (toolName: string, bench: string): string => `${toolName}@bench:${bench}`;
