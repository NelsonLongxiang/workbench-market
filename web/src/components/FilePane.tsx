/**
 * 会话页最右边：旁边打开的一个文件。点会话里写着的文件名就打开，不离开这一句，看着文件照样能接着说。
 * 先问那台在哪、多大、给不给看（web/src/session-file.ts），再交给 DSH 官方的预览画（cordis-shell/file-host.ts，点开第一个文件才加载）。
 * 没看成的，写一句为什么、放一个能点的：再打开一次，或者去那台点「允许」。没有下载，也没有「在本机打开」。
 * 点了文件里写着的另一个文件，接着看那一个，点「返回」回来；前面那几个还开着，不用重取。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Skeleton, Typography } from 'antd';
import type { FileAsked } from '../cordis-shell/conversation-host';
import { useMounted } from '../cordis-shell/use-conversation';
import { elsewhere, splitPath } from '../file-words';
import { opening, type Use } from '../open-hands';
import { fileSize } from '../review-view';
import { lookAt, type FileFound, type FileOf, type FileRefusal, type Hears } from '../session-file';
import RelTime from './RelTime';

/** n：点了第几次。同一个文件又点一次，也算一次 */
export interface FileOpened { readonly asked: FileAsked; readonly n: number }
interface Pane {
  node: string; session: string; file: FileOpened;
  /** 会话在哪个文件夹干活；不知道的不给 */
  folder?: string;
  /** 要开通看文件：文件夹里的（files），还是连它亲手交的（handed） */
  onOpen: (use: Use) => void;
  /** 对话就要变宽变窄了：眼前那一句留在原处 */
  hold: () => void;
  onClose: () => void;
}

export default function FilePane({ node, session, file, folder, onOpen, hold, onClose }: Pane) {
  const [full, setFull] = useState(false), [inside, setInside] = useState<{ n: number; files: readonly FileAsked[] }>({ n: 0, files: [] });
  // 会话里又点了一个，从那一个重新算起
  const files = [file.asked, ...(inside.n === file.n ? inside.files : [])], last = files.length - 1, shown = files[last];
  const deeper = (more: readonly FileAsked[]) => setInside({ n: file.n, files: more });
  return <section className={full ? 'wm-box wm-fp full' : 'wm-box wm-fp'} aria-label="旁边打开的文件" data-testid="file-pane">
    {!full && <Edge hold={hold} />}
    <header className="wm-fp-head">
      {last > 0 && <Button size="small" onClick={() => deeper(files.slice(1, -1))} data-testid="file-back">返回</Button>}
      <h2 title={shown.path}>{splitPath(shown.path).name}</h2>
      <Button size="small" onClick={() => setFull(!full)} data-testid="file-full">{full ? '退出全屏' : '全屏'}</Button>
      <Button size="small" onClick={onClose} data-testid="file-close">关闭</Button>
    </header>
    {files.map(({ path, line, at, said = false }, i) => <Contents key={`${i} ${at} ${path}`} hidden={i < last} file={{ node, session, path, ...(at === undefined ? {} : { at }) }} said={said} line={line} times={i ? 0 : file.n}
      onOpen={(use) => onOpen(use === 'files' && said && elsewhere(path, folder) ? 'handed' : use)} onFile={(path, line) => deeper([...files.slice(1), { path, at, ...(line ? { line } : {}) }])} />)}
  </section>;
}

/** 文件左边那条边：按住拖，改它占多宽。记在并排的那一层上，换一个文件、关了再开都还是这么宽 */
function Edge({ hold }: { hold: () => void }) {
  const from = useRef<{ x: number; width: number } | null>(null), done = () => { from.current = null; };
  return <div className="wm-fp-edge" role="separator" aria-orientation="vertical" aria-label="文件占多宽" title="按住左右拖，改宽窄" data-testid="file-edge"
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth }; }}
    onPointerMove={(e) => {
      if (!from.current) return;
      const all = e.currentTarget.parentElement!.parentElement!;
      hold();
      all.style.setProperty('--wm-fp-share', `${((from.current.width + from.current.x - e.clientX) / all.clientWidth) * 100}%`);
    }} onPointerUp={done} onLostPointerCapture={done} />;
}

const OFFICE: FileRefusal = { text: 'Word、PPT 这里还看不了。让它另存一份 PDF，就能在这里看。' };
const GONE: FileRefusal = { text: '预览没装上，多半是市场刚更新过。刷新这一页，再点开。' }, BROKEN: FileRefusal = { text: '这个文件画到一半出错了。再打开一次还不行，让它换一种格式另存一份。', next: 'again' };
/** 取了这么久还没完，才写着取到多少：一闪就好的不写 */
const SLOW = 1_500;
/** 一个文件：大小、几时改的、在哪；下面是它的内容，或者为什么没看成。times：在会话里点过它几次 */
function Contents({ file, said, line, times, hidden, onOpen, onFile }: { file: FileOf; said: boolean; line?: number; times: number; hidden: boolean; onOpen: (use: Use) => void; onFile: (path: string, line?: number) => void }) {
  const [turn, setTurn] = useState(1), [seen, setSeen] = useState<FileFound | null>(null), [why, setWhy] = useState<FileRefusal | null>(null);
  const [got, setGot] = useState(''), [wants, setWants] = useState<Parameters<NonNullable<Hears['wants']>>[0]>(), [missed, setMissed] = useState<readonly string[]>([]), [loose, setLoose] = useState(false), told = useRef({ since: 0, at: 0 });
  const box = useRef<HTMLDivElement>(null), again = () => { setSeen(null); setWhy(null); setTurn(turn + 1); };
  useEffect(() => {
    if (/\.(?:doc|ppt)x?$/i.test(file.path)) { setWhy(OFFICE); return; }
    const stop = new AbortController();
    void lookAt(file, stop.signal, said).then((r) => { if (stop.signal.aborted) return; if (r.ok) setSeen(r.value); else setWhy(r.why); });
    return () => stop.abort();
  }, [turn]);
  const { mounted, failed } = useMounted(box, seen ? String(turn) : '', async (container, gone) => {
    const { mountFile } = await import('../cordis-shell/file-host');
    gone.throwIfAborted();
    return mountFile(container, { file, found: seen!, line }, {
      onFile, broken: (gone) => setWhy(gone ? GONE : BROKEN), renewed: setSeen, loose: setLoose, wants: (what) => { setWants(what); setMissed([]); }, missed: (path) => setMissed((all) => (all.includes(path) ? all : [...all, path])),
      tell: (now, all) => {
        const t = told.current, time = Date.now();
        if (now >= all) { told.current = { since: 0, at: 0 }; setGot(''); return; }
        t.since ||= time;
        if (time - t.since < SLOW || time - t.at < 250) return;
        t.at = time;
        setGot(all ? `${fileSize(now)} / ${fileSize(all)}` : fileSize(now));
      },
    });
  });
  // 在会话里又点了它一次：没看成的再打开一次，看着的滚到写着的那一行
  const before = useRef(times), granted = useSyncExternalStore(opening.subscribe, opening.count), had = useRef(granted);
  useEffect(() => {
    if (before.current === times) return;
    before.current = times;
    if (why) again(); else mounted?.go(line);
  }, [times]);
  // 他在那台点了「允许」：自己打开
  useEffect(() => { if (had.current !== granted) { had.current = granted; if (why?.next === 'files' || why?.next === 'handed') again(); } }, [granted]);
  const no = why ?? (failed && GONE), use = no?.next;
  const { sites = [], pictures = 0 } = wants ?? {}, lacks = [
    sites.length > 0 && `这里不联网，它要从 ${sites.slice(0, 2).join('、')}${sites.length > 2 ? ` 等 ${sites.length} 处` : ' '}取的东西出不来。`,
    pictures > 0 && `放在它旁边的 ${pictures} 张图没有带进来。`,
    missed.length > 0 && `旁边有 ${missed.length} 个样式或脚本没取到，看着可能不对。`,
    loose && '这份 JSON 原来挤在一起没换行，这里排开了给你看，行号不是原来的。',
  ].filter(Boolean).join('');
  return <div className="wm-fp-file" hidden={hidden} data-testid="file-contents" data-state={no ? 'refused' : mounted ? 'open' : 'reading'}>
    {seen && !no && <div className="wm-fp-about">
      <span data-testid="file-got">{got ? `正在取 ${got}` : <>{fileSize(seen.bytes)}{seen.at && <> · <RelTime value={new Date(seen.at).toISOString()} /></>}</>}</span>
      <span className="wm-fp-dir" title={seen.full}><bdi>{splitPath(seen.full).dir}</bdi></span>
      <Typography.Text copyable={{ text: seen.full, icon: ['复制路径', '已复制'], tooltips: false }} />
    </div>}
    {!no && lacks && <p className="wm-fp-note" role="status" data-testid="file-lacks">{lacks}</p>}
    {!no && !mounted && <div role="status" className="wm-ss-pad" data-testid="file-reading"><p className="wm-ss-quiet">正在从那台电脑取，线路慢的话要几秒。</p><Skeleton active title={false} /></div>}
    {no && <div role="alert" className="wm-ss-pad wm-fp-no" data-testid="file-refused">
      <p>{no.text}</p>
      {use === 'again' ? <Button onClick={again} data-testid="file-again">再打开一次</Button> : use && <Button type="primary" onClick={() => onOpen(use)} data-testid="file-allow">开通看文件</Button>}
    </div>}
    <div ref={box} className="wm-fp-host" hidden={!!no} />
  </div>;
}
