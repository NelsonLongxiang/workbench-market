/** 站里画 Markdown 共用的几样：表格写法的解析、图不取，和会话里它说的一整段。技能的正文、全景的单子用它 */
import type { ReactNode } from 'react';
import Markdown, { type Options } from 'react-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { safeLink } from '../bench-blocks/blocks-view';
import { strong } from '../cordis-shell/seat-conversation/answer-text';

/** 表格这些 GitHub 写法 react-markdown 自己不认；用已经装着的两个解析件接上，不另加依赖 */
export const tables: NonNullable<Options['remarkPlugins']>[number] = function (this: { data: () => unknown }) {
  const d = this.data() as { micromarkExtensions?: unknown[]; fromMarkdownExtensions?: unknown[] };
  (d.micromarkExtensions ??= []).push(gfm());
  (d.fromMarkdownExtensions ??= []).push(gfmFromMarkdown());
};

/** 图只写一句：站外的图不替人去连，写成本机路径的也取不到 */
export const noImage = ({ alt }: { alt?: string }) => <>{alt ? `（图：${alt}）` : '（图）'}</>;

/** 粗体从标点开始、前面紧挨着中文的（「按**《规程》**办」），照会话窗口里的认法 */
const glued: typeof tables = function (this: { data: () => unknown }) { ((this.data() as { micromarkExtensions?: unknown[] }).micromarkExtensions ??= []).push({ text: { 42: strong } }); };
const PLUGINS = [tables, glued];
/** 会话里它说的一整段，摆在窗口外面给他看：图不取，只有 http / https 的网址能点，别的链接、文件名都是字 */
const toldLink = ({ href, children }: { href?: string; children?: ReactNode }) => { const to = safeLink(href); return to ? <a href={to.href} title={to.href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>; };
export const Told = ({ text }: { text: string }) => <Markdown skipHtml remarkPlugins={PLUGINS} components={{ img: noImage, a: toldLink }}>{text}</Markdown>;
