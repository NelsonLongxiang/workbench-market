/**
 * 看文件那一块里市场自己画的两处，画在官方预览（file-host.ts）的 React 根里：
 *
 * - md 的正文：还是官方的 MarkdownText 画。图只从会话那台取，写着别处地址的一律不取；链到旁边文件的，点了接着看那一个；
 * - 网页外面的框：官方那一层挡不住它往外发、自己跳走，再套两层（web/src/file-view.ts 的 boxed）。
 */
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { MarkdownDelegateProvider, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { safeLink } from '../bench-blocks/blocks-view.ts';
import { boxed, PREVIEW_SANDBOX } from '../file-view.ts';
import { besideFile, pictureFile } from '../file-words.ts';
import { atMost } from '../session-file.ts';
import { answerText } from './seat-conversation/answer-text.ts';

/** 正打开的这一份：在那台的哪里、它旁边的图怎么放上、点了它里头写着的另一个文件怎么办 */
export interface Doc { readonly full: string; readonly picture: (img: HTMLImageElement, path: string) => void; readonly onFile: (path: string, line?: number) => void }
export const DocContext = createContext<Doc | null>(null);

/** 官方只画写着完整网址的图。先给一个取不到的网址占着，画出来之前换掉，不会真去取 */
const HELD = 'https://picture.invalid/';
/** 写在里头的图照画，旁边的图先占着；写着别处地址的是 null */
const pictureOf = (full: string, said: string) => (/^\s*data:image\//i.test(said) ? said.trim() : pictureFile(full, said));
/** 比这还长的，不先改写法（要多解析一遍，页面会停住）：公式照官方的认，不该取的图照样不取 */
const LONG = 200_000;

export const DocText = memo(function DocText({ text, ...rest }: ComponentProps<typeof MarkdownText>) {
  const { full, picture, onFile } = useContext(DocContext)!, box = useRef<HTMLDivElement>(null);
  const drawn = useMemo(() => (text.length > LONG ? text : answerText(text, { picture: (said) => pictureOf(full, said) !== null })), [text, full]);
  const pictures = useMemo(() => ({ resolve(said: string) { const path = pictureOf(full, said); return path === null ? undefined : HELD + encodeURIComponent(path); } }), [full]);
  // 画好了、浏览器还没去取的这一刻：图的地址都摘掉，会话那台上的换成取来的；链接只认完整的网址。写法再怎么绕都一样
  useLayoutEffect(() => {
    for (const img of box.current!.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? '';
      if (/^(?:blob|data):/.test(src)) continue;
      img.removeAttribute('src');
      if (!src.startsWith(HELD)) continue;
      const path = decodeURIComponent(src.slice(HELD.length));
      if (path.startsWith('data:')) img.src = path; else picture(img, path);
    }
    for (const a of box.current!.querySelectorAll('a')) if (!safeLink(a.getAttribute('href'))) a.removeAttribute('href');
  });
  const open = useCallback((path: string, { line }: { line?: number } = {}) => onFile(besideFile(full, path), line), [full, onFile]);
  return <MarkdownDelegateProvider openFile={open}>
    <div ref={box}><MarkdownText {...rest} text={drawn} pathImages={pictures} /></div>
  </MarkdownDelegateProvider>;
});

/** md 里的图：快看到了才取，一次两张。浏览器对一个站一次只连六条，取图的不能把会话那边的占了。取不到的写着图的说明 */
export function createPictures(load: (path: string, signal: AbortSignal) => Promise<Blob | null>) {
  const closed = new AbortController(), turn = atMost(2), paths = new WeakMap<Element, string>(), addresses = new Map<string, Promise<string>>();
  const fetched = async (path: string) => {
    const blob = closed.signal.aborted ? null : await load(path, closed.signal);
    if (!blob || closed.signal.aborted) return 'data:,';
    const url = URL.createObjectURL(blob);
    closed.signal.addEventListener('abort', () => URL.revokeObjectURL(url));
    return url;
  };
  const near = new IntersectionObserver((all) => {
    for (const { target, isIntersecting } of all) if (isIntersecting) {
      near.unobserve(target);
      const path = paths.get(target)!;
      if (!addresses.has(path)) addresses.set(path, turn(() => fetched(path)));
      void addresses.get(path)!.then((url) => { (target as HTMLImageElement).src = url; });
    }
  }, { rootMargin: '600px', scrollMargin: '600px' } as IntersectionObserverInit);
  return {
    put(img: HTMLImageElement, path: string) { paths.set(img, path); near.observe(img); },
    dispose() { closed.abort(); near.disconnect(); },
  };
}

/** 官方画网页用的那个框，换成套了两层规矩的。它把网页和旁边的样式、脚本装好，放在一个 blob: 地址上；别的地址一律不开 */
export function WebPage({ src = '', name, className, title }: ComponentProps<'iframe'>) {
  const doc = useContext(DocContext);
  const token = useMemo(() => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Math.random().toString(36).slice(2)}-${Date.now()}`), [src]);
  const [page, setPage] = useState<{ src: string; html: string | null }>();
  useEffect(() => {
    const stop = new AbortController();
    const protocol = typeof window !== 'undefined' ? window.location.protocol : 'https:';
    void (src.startsWith('blob:') ? fetch(src, { signal: stop.signal }).then((r) => r.text()) : Promise.reject())
      .then((html) => setPage({ src, html: boxed(html, { token, protocol }) }), () => { if (!stop.signal.aborted) setPage({ src, html: null }); });
    return () => stop.abort();
  }, [src, token]);
  useEffect(() => {
    if (!doc) return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== 'null' || !ev.data || typeof ev.data !== 'object') return;
      const msg = ev.data as { type?: unknown; token?: unknown; href?: unknown };
      if (msg.type !== 'wm-preview-file' || msg.token !== token || typeof msg.href !== 'string') return;
      const raw = msg.href.trim();
      if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(raw)) return;
      const lineMatch = /#L([1-9]\d*)/i.exec(raw);
      const line = lineMatch ? Number(lineMatch[1]) : undefined;
      let clean = raw.split(/[?#]/)[0];
      try { clean = decodeURIComponent(clean); } catch { /* 保留原样 */ }
      if (!clean || /[\x00-\x1f\x7f]/.test(clean)) return;
      doc.onFile(besideFile(doc.full, clean), line);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc, token]);
  if (page?.src !== src) return null;
  return page.html === null ? <p role="alert" className="wm-ss-pad">这张网页没打开，点「重新读取」再试。</p>
    : <iframe name={name} className={className} title={title} srcDoc={page.html} sandbox={PREVIEW_SANDBOX} referrerPolicy="no-referrer" data-html-preview="" />;
}
