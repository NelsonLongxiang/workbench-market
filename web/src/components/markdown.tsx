/** 站里画 Markdown 共用的两样：表格写法的解析，和图不取。技能的正文、会话里的话都用它 */
import type { Options } from 'react-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';

/** 表格这些 GitHub 写法 react-markdown 自己不认；用已经装着的两个解析件接上，不另加依赖 */
export const tables: NonNullable<Options['remarkPlugins']>[number] = function (this: { data: () => unknown }) {
  const d = this.data() as { micromarkExtensions?: unknown[]; fromMarkdownExtensions?: unknown[] };
  (d.micromarkExtensions ??= []).push(gfm());
  (d.fromMarkdownExtensions ??= []).push(gfmFromMarkdown());
};

/** 图只写一句：站外的图不替人去连，写成本机路径的也取不到 */
export const noImage = ({ alt }: { alt?: string }) => <>{alt ? `（图：${alt}）` : '（图）'}</>;
