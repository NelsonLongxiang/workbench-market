/** 长清单分页（属主 2026-12-24 的 OA 规范：长清单分页，首屏 6 到 8 条）：一页十条，不到一页不出页码；要多看，在页码旁边选 20、50 条。
 *  各页的表格都用这一份，不各写各的。 */
import type { TablePaginationConfig } from 'antd';

export const PAGE_SIZE = 10;
export const PAGING: TablePaginationConfig = { defaultPageSize: PAGE_SIZE, showSizeChanger: true, pageSizeOptions: [PAGE_SIZE, 20, 50], showTotal: (n) => `共 ${n} 条` };
/** total：一共几条。自己去取数、事先不知道几条的表（ProTable 的 request）直接用 PAGING */
export const paging = (total: number): TablePaginationConfig | false => (total > PAGE_SIZE ? PAGING : false);
