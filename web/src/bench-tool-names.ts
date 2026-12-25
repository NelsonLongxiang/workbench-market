import { MARKET_TOOL_SAYS } from './market-tool-names.ts';

/** 台上的工具各是干什么的，一句话说给批的人看：等你拍板、台的 MCP 授权、谁能做什么这几处用。代号留在括号里，跟会话说的是同一个东西。
 *  名单照 server/src/bench-mcp-tools.ts 的 BENCH_TOOL_DEFS，漏一个 scripts/answer-via-unit.mjs 就红；市场自己的工具在 market-tool-names.ts；
 *  两处都没收录的（旧授予、别处来的）照原样写代号。 */
export const BENCH_TOOL_SAYS: Readonly<Record<string, string>> = {
  dataset_list: '看有哪些数据集',
  dataset_query: '查数据',
  dataset_snapshots: '看留过哪些快照',
  view_get: '读视图的配置',
  view_versions: '看视图改过哪几版',
  view_diff: '比两版视图差在哪',
  report_list: '看有哪些报告',
  report_get: '读一份报告',
  report_dimension_get: '看报告有哪些维度和模板版本',
  report_template_get: '读报告模板',
  report_binding_get: '看报告用哪版模板、从哪取数',
  dataset_define: '建数据集，或改它的列',
  dataset_replace: '把一个数据集的行整份换掉',
  dataset_upsert: '改行、加行',
  dataset_append: '加行',
  dataset_delete_rows: '删行',
  dataset_drop: '删数据集，有数据的要人再确认',
  dataset_purge: '彻底清掉退役满期的数据集',
  dataset_snapshot: '留一份快照',
  dataset_restore: '把数据集退回到某份快照',
  view_put: '改视图',
  view_rollback: '把视图换回旧的一版',
  report_generate: '生成一份报告',
  report_respond: '对报告里的结论表态',
  image_ingest: '存图片',
};

const says = (tool: string): string | null => (Object.hasOwn(BENCH_TOOL_SAYS, tool) ? BENCH_TOOL_SAYS[tool] : Object.hasOwn(MARKET_TOOL_SAYS, tool) ? MARKET_TOOL_SAYS[tool] : null);
/** 「留一份快照」：一列要写十几个工具的地方用，代号另放在悬停里 */
export const benchToolSays = (tool: string): string => says(tool) ?? tool;
/** 「留一份快照（dataset_snapshot）」：要拍板、要跟会话对得上的地方用 */
export const benchToolText = (tool: string): string => (says(tool) ? `${says(tool)}（${tool}）` : tool);
