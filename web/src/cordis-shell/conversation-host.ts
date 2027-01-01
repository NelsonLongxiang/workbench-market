/**
 * #1107 D2：DSH 对话界面的宿主。给一个容器和一个会话（席位会话、各节点上的会话），装一份独立的 Cordis 上下文：
 *
 * - 上游原样的 `ui-renderer`、`client-locale`、`ui-session`、`ui-context-menu`、`ui-conversation`（输入框）、`ui-chat`（消息列表）、
 *   `ui-tool`（它调的每个工具：命令和输出、改了哪几行、查了什么）、`ui-deliverables`（它交出来的文件，一轮末尾的卡片）；能在这里换模型的，另装 `ui-model-selection`（输入框旁边选模型和思考等级的菜单）；
 * - 它们要的其它服务由市场给：`sessions` 是 seat-conversation/sessions.ts（接现有席位会话接口），换模型的几样是 seat-conversation/models.ts，
 *   远程通道、配置、文件上传、工作区这些没有对应物的给空实现；
 * - 一个只声明 `main` 插槽的最小外框（上游的整套应用框架不引）；
 * - 上游留好的插口里放市场自己的几小块（seat-conversation/ChatParts.tsx），颜色和字号照 dsh-theme.css。
 *
 * 换会话＝dispose 后按新的再装一次，包本身一页里只执行一次。只由页面按需 import：这个文件往下的依赖都不进首屏。
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import * as React from 'react';
import * as JsxRuntime from 'react/jsx-runtime';

import { createSeatConversationDataSource, type ConversationDataSource } from './conversation-datasource.ts';
import { constant, freshContext, given, plugin, putIcons, wording } from './dsh-plugins.ts';
import { loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';
import './dsh-theme.css';
import { AnswerText, copyPath, CutContext, DraftLine, FILE_OFF_HINT, FileHintContext, FileNoticeContext, FileNoticeToast, FileOpenContext, FoundText, ImageDraftTray, ImagePickButton, Left, LongText, ModelAfter, ModelLine, QueueLine, SayLine, TaskAnswer, Untimed, UserMessageImages, Who, type FileNotice, type FileWritten, type ModelSeat } from './seat-conversation/ChatParts.tsx';
import { ChoiceLine, type Choose } from './seat-conversation/ChoiceCard.tsx';
import type { Desk } from './seat-conversation/drafts.ts';
import { fromHere, LEFT_ROW, QUIET_ROW, seqOfRow } from './seat-conversation/events.ts';
import { createModels, type ModelAccess } from './seat-conversation/models.ts';
import { createSeatSessions, store, type Observable, type Past, type SeatSnapshot, type Spot, type StagedDraftImage, type Standing } from './seat-conversation/sessions.ts';
import { stayPut } from './seat-conversation/stay-put.ts';
import type { Choice } from '../choice-view.ts';
import type { GoalBook } from '../goal-book.ts';
import type { TryBook } from '../last-try.ts';
import { requestId as anyId, type SeatTarget, type SessionEvent, type SessionProblem } from '../seat-session.ts';
import { noImages, validateImageBatch } from '../session-images.ts';
import { usesText, type Uses } from '../session-model.ts';
import type { Plan, TaskSaid } from '../sessions-view.ts';
import type { Shelf } from '../unseen.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游插件之间的服务类型不引进来（api 类包会带进 DSH 运行时） */
/** 他点的那个文件；at：写在第几条里 */
export interface FileAsked extends FileWritten { readonly at?: number }

/** 开哪个会话、怎么读怎么说 */
export interface ConversationOptions {
  readonly id: string;
  /** 会话叫什么。一句话都还没有的时候，写在输入框上面 */
  readonly name: string;
  readonly datasource: ConversationDataSource;
  /** 页面自己定时重读，也知道它在不在干活，打开的时候先给一次。席位会话的抽屉没有这些：给「刷新」，回车怎么发由人选 */
  readonly standing?: Standing;
  /** 停当前轮之前先问一句 */
  readonly confirmStop?: () => Promise<boolean>;
  /** 他亲手发的这句，要不要先动它的目标。只有「会话」页有 */
  readonly plan?: (text: string) => Plan | undefined;
  /** 智能体替他拟好、等他发的话往哪放。只有「会话」页有 */
  readonly desk?: Desk;
  /** 在这里立的、改的目标记在哪；目标那一行上点了「改」，写目标的那一块由页面打开。只有「会话」页有 */
  readonly goals?: GoalBook;
  readonly onAim?: () => void;
  /** 点了发送没送到的那一句，为什么，记在哪：刷新了、换个标签打开，字还在框里，上面就还写着。只有「会话」页有 */
  readonly tried?: TryBook;
  /** 它自己写的「当前任务」由页面另外摆出来：读到了更新的一份、没有了都说一声，话里的那几行收成一行。不给就照原样写在话里 */
  readonly onTask?: (task: TaskSaid | undefined) => void;
  /** 它停下来让人选：认出来、有变化都说一声，页面定了再用 setChoice 摆出来；点了哪一样，写进输入框也由页面办（onChoose）。只有「会话」页有 */
  readonly onChoice?: (choice: Choice | null) => void;
  readonly onChoose?: Choose;
  /** 去那台的线路很慢：打开时只读一页，更早的由人往前翻，平常只要新的 */
  readonly slow?: boolean;
  /** 说出去了、还没在会话里看到的几句记在哪。只有「会话」页有 */
  readonly shelf?: Shelf;
  /** 看有哪些模型、换成哪一个。只有「会话」页给；摆不摆由页面定（setModel） */
  readonly models?: ModelAccess;
  /** 点了会话里写着的文件，在旁边打开。files：这个会话的文件这会儿能不能从这里看，打开的时候先给一次，变了用 setFiles 说；不能看的，点了链接照旧只复制路径 */
  readonly onFile?: (file: FileAsked) => void;
  readonly files?: boolean;
  /** 排着的话能不能撤回、做不到的原因，以及撤回后通知页面刷新清单 */
  readonly canRecall?: boolean;
  readonly cannotRecall?: string;
  readonly onRecalled?: () => void;
  /** 这个会话此刻能不能发图（严格按节点报的 can.image） */
  readonly images?: boolean;
  /** 只给看（聊天室右边那一栏）：排着的几句一个按钮也不摆；fileHint：不在这里开文件，悬停写去哪开 */
  readonly looking?: boolean;
  readonly fileHint?: string;
}

export interface MountedConversation {
  /** 重读最新一页（现在没有推送）。quiet：页面自己定时读的，没发成的那句提示留着 */
  readonly refresh: (quiet?: boolean) => Promise<void>;
  /** 停掉当前轮，排队的保留。返回给人看的结果 */
  readonly stop: () => Promise<{ ok: boolean; text: string }>;
  /** 之后发出的话，是排队还是发给当前轮 */
  readonly setSendMode: (mode: 'queue' | 'steer') => void;
  /** 改输入框里还没发的字（点常用的话用），并把光标放进去 */
  readonly edit: (change: (draft: string) => string) => void;
  /** 它在不在干活变了：输入框据此给「发送」还是「停止」，最后一轮据此写「已完成」 */
  readonly setStanding: (now: Standing) => void;
  /** 输入框上面摆哪一次的选择题；null 是不摆 */
  readonly setChoice: (choice: Choice | null) => void;
  /** 写目标的那一块开着没有：开着就去把目标的原话读全 */
  readonly setAiming: (on: boolean) => void;
  /** 目标在那一块里立上了、改好了（text 是送去的全文）、撤掉了（null）；words 是那台的答复，清单跟上之前写在目标那一行；was 是点的时候目标走到哪 */
  readonly aimed: (text: string | null, words: string, was: SeatSnapshot['goal']) => Promise<void>;
  /** 打开那一块时问来的：那台说，它现在的目标写的就是这一句 */
  readonly aimIs: (text: string) => void;
  /** 「发出」旁边写着用哪个模型的那一处怎么摆：能在这里换（pick）、只写着、旁边放一个开通的按钮；null 是不摆。换了摆法，框里没发的字还在 */
  readonly setModel: (seat: ModelSeat | null) => void;
  /** 会话里写着的文件能不能点开 */
  readonly setFiles: (can: boolean) => void;
  /** 排着的话此刻能不能撤回及做不到的原因 */
  readonly setRecall: (can: boolean, cannot?: string) => void;
  /** 这个会话此刻能不能发图 */
  readonly setImages: (can: boolean) => void;
  /** 窗口就要变宽变窄了：眼前那一句留在原来的高度 */
  readonly hold: () => void;
  /** 翻到那一句，露在最上面，那一轮收着的步骤展开：他说的停在那一句，它说的停在那一轮的开头。没翻到是 false */
  readonly reveal: (spot: Spot, signal: AbortSignal) => Promise<boolean>;
  /** 先写好的第一句没说成，字放进了输入框（edit）：写明为什么 */
  readonly setUnsent: (why: SessionProblem) => void;
  /** 窗口里现在的样子：它没做完的目标（goal）和目标的原话（aim）、那台把他从这里说的话当成谁说的（voice） */
  readonly state: Observable<SeatSnapshot>;
  /** 放进剪贴板，按 http 打开的也行。返回放成了没有 */
  readonly copy: (text: string) => Promise<boolean>;
  readonly dispose: () => Promise<void>;
}

/** 它写的正文、工具查回来的东西，各用哪个组件画 */
const ANSWERS = given(AnswerText), TASKS = given(TaskAnswer), FOUND = given(FoundText);
/** 交付的卡片一画出来就去问这台主机能不能在桌面上打开文件，问不到就写一行、给「重试」。这里只在旁边看，不问；不问的，那一行就没有 */
const unasked = () => {};
const jsx: typeof JsxRuntime.jsx = (type, props: any, key) => JsxRuntime.jsx(type, props?.reloadPresentedHost ? { ...props, reloadPresentedHost: unasked } : props, key);
const CARDS = given(undefined, { 'react/jsx-runtime': { ...JsxRuntime, jsx } });

/** 消息列表怎么摆照上游的缺省：正在办的一轮一步一行平铺，办完的收成一行、说过的话都留着。用了多少令牌不列，节点没给 */
const CHAT = { performanceUsage: 'compact' };

/** 市场没有对应物的服务：给最小的空实现，凡是会写东西的一律如实说不支持。enter：输入框自己的设置（在干活时回车怎么发）；openFile：点了一步里的文件路径；models：换模型的几样 */
function standIns(
  enter: object,
  openFile: (address: string, line?: number) => void,
  models?: ReturnType<typeof createModels>,
  stageImage?: (file: File, mediaType: string, name?: string) => { ok: true; value: { receiptId: string } } | { ok: false; error: { code: string; message: string } },
) {
  const form = { ...constant({ value: undefined }), set: async () => {} };
  const refuse = async () => ({ ok: false as const, error: { code: 'seat/unsupported', message: '只支持发 PNG、JPEG、WebP 图片，暂不支持其他文件' } });
  const forms: Record<string, object> = { 'ui-conversation': { ...form, ...enter }, 'ui-chat': { ...form, ...constant({ value: CHAT }) } };
  return {
    configForms: { get: (name: string) => forms[name] ?? form, developerTools: { enabled: constant(false) } },
    remote: { $on: (name: string, run: () => void) => models?.on(name, run) ?? (() => {}), $host: {}, session: models?.remote ?? {} },
    'remote.session': models?.remote ?? {},
    // 「/」指令这里没有；换模型的组件要往里登记一条，收下不管
    commandUi: { register: () => () => {}, popupFor: () => undefined },
    connection: { state: constant(undefined) },
    sidebarRight: { openResource: (address: string, how?: { params?: { line?: number } }) => openFile(address, how?.params?.line), openTab: () => {} },
    fileDrag: { actions: { prepare: async () => undefined, reportFailure: () => {} } },
    remoteAccess: { source: () => constant(undefined), whenAccess: () => () => {} },
    fileUpload: {
      upload: refuse,
      uploadImage: async (_sid: string, file: File, mediaType: string, name?: string) => (stageImage ? stageImage(file, mediaType, name) : refuse()),
    },
    uiWorkspace: { openWorkspace: () => {}, openSession: () => {} },
    // 快捷键不接管：市场页面有自己的
    shortcuts: { catalog: constant([]), describeBinding: () => ({ keys: [] }), registerFixed: () => () => {}, observeFixedInput: () => () => {} },
  };
}

/** 上游的几个包，一个一个装：一页里只执行一次（dsh-plugins.ts），再开一个窗口直接拿来用。答话用哪个组件画，两种窗口不一样（answers） */
async function packages(answers: typeof TASKS) {
  const renderer = await loadDshUiRenderer();
  const locale = await plugin('@deepseek-ai/dsh-client-locale', () => import('@deepseek-ai/dsh-client-locale/client' as string));
  const uiSession = await plugin('@deepseek-ai/dsh-client-ui-session', () => import('@deepseek-ai/dsh-client-ui-session/client' as string));
  const contextMenu = await plugin('@deepseek-ai/dsh-client-ui-context-menu', () => import('@deepseek-ai/dsh-client-ui-context-menu/client' as string));
  const conversation = await plugin('@deepseek-ai/dsh-client-ui-conversation', () => import('@deepseek-ai/dsh-client-ui-conversation/client' as string));
  const chat = await plugin('@deepseek-ai/dsh-client-ui-chat', () => import('@deepseek-ai/dsh-client-ui-chat/client' as string), answers);
  const tool = await plugin('@deepseek-ai/dsh-client-ui-tool', () => import('@deepseek-ai/dsh-client-ui-tool/client' as string), FOUND);
  const cards = await plugin('@deepseek-ai/dsh-client-ui-deliverables', () => import('@deepseek-ai/dsh-client-ui-deliverables/client' as string), CARDS);
  return { renderer, locale, uiSession, contextMenu, conversation, chat, tool, cards };
}
/** 「会话」页一打开就先装好，不等清单读完、定下来看哪一个 */
export const prepare = (): Promise<unknown> => packages(TASKS);

export const mountSeatConversation = (container: HTMLElement, target: SeatTarget): Promise<MountedConversation> =>
  mountConversation(container, { id: target.seat_id, name: '席位', datasource: createSeatConversationDataSource(target) });

export async function mountConversation(container: HTMLElement, { id, name, datasource: source, standing, confirmStop, plan, desk, goals, onAim, tried, onTask, onChoice, onChoose, slow, shelf, models: access, onFile, files, canRecall, cannotRecall, onRecalled, images: imagesAllowed, looking, fileHint = FILE_OFF_HINT }: ConversationOptions): Promise<MountedConversation> {
  const { renderer, locale, uiSession, contextMenu, conversation, chat, tool, cards } = await packages(onTask ? TASKS : ANSWERS);

  const { root, fibers, use, dispose: undo } = freshContext();
  let seat: ReturnType<typeof createSeatSessions<unknown>> | null = null;
  /** 它在用哪个模型：哪一家的会话，最新一页都带着；没说的是旧版本。在这里换过、问过的，照那台答的 */
  const uses = store(''), tells = (now?: Uses) => uses.set(now ? usesText(now) : '');
  const models = access && createModels(access, (words) => seat?.note(words), () => {
    const waits = seat!.asking('model');
    let told = false;
    // 要对的短码写在输入框上面，开着的菜单正好盖着它：光标回到输入框，菜单就收了
    return { ...waits, confirm: (code) => { if (code !== null && !told) { told = true; focus(); } waits.confirm(code); } };
  }, tells);
  const datasource: ConversationDataSource = {
    ...source,
    async readPage(ask, signal) {
      const at = Date.now(), page = await source.readPage(ask, signal), { model, effort } = page.now ?? {};
      if (page.now) { if (models) models.hear({ model, effort }, at); else tells(model ? { model, effort } : undefined); }
      return page;
    },
  };
  /** 选了排在后面还是现在插话，写进对话组件的设置：它在干活的时候，发送按钮的说法跟着变 */
  const enter = createSnapshotStore({ value: { busyEnter: 'queue' as 'queue' | 'steer' } });
  const sendMode = () => enter.getSnapshot().value.busyEnter;
  /** 点了一个文件：写在第几条里，看点的那一行 */
  const canFiles = store(!!files && !!onFile);
  const canImages = store(!!imagesAllowed);
  const draftImageCount = store(0);
  /** 框里这一句上次没送到：写在输入框上面的那一行 */
  const past = store<Past | null>(null);
  const stagedDrafts = new Map<string, StagedDraftImage>();
  let attachmentBridge: { addFiles: (files: readonly File[]) => void; count: number } | null = null;
  const bindBridge = (next: { addFiles: (files: readonly File[]) => void; count: number } | null) => {
    attachmentBridge = next;
    draftImageCount.set(next?.count ?? 0);
  };
  const intakeImages = async (incoming: readonly File[]) => {
    if (disposed || incoming.length === 0) return;
    if (!canImages.getSnapshot()) {
      seat?.fail(noImages(id));
      return;
    }
    const checked = await validateImageBatch(incoming, attachmentBridge?.count ?? 0);
    if (disposed) return;
    if (!checked.ok) {
      seat?.fail(checked.error);
      return;
    }
    if (checked.files.length > 0) {
      seat?.fail('');
      attachmentBridge?.addFiles(checked.files);
    }
  };
  const stageImage = (file: File, mediaType: string, name?: string) => {
    if (!canImages.getSnapshot()) return { ok: false as const, error: { code: 'seat/no-images', message: noImages(id) } };
    const receiptId = `wm-img-${anyId()}`;
    stagedDrafts.set(receiptId, { file, mediaType, name });
    return { ok: true as const, value: { receiptId } };
  };
  const fileNotice = store<FileNotice | null>(null);
  let noticeSeq = 0;
  const showFileNotice = (words: string, path: string, anchor: Element | null) => {
    const target = anchor?.isConnected ? (anchor.closest('button') ?? anchor) : null;
    const r = target?.getBoundingClientRect() ?? null;
    const rect = r && (r.width || r.height) ? { left: r.left, top: r.top, bottom: r.bottom, width: r.width } : null;
    fileNotice.set({ words, path, rect, seq: ++noticeSeq });
  };
  const clearFileNotice = () => fileNotice.set(null);
  let clicked: Element | null = null;
  const still = stayPut(container, () => clicked);
  const rowId = (row?: HTMLElement | null) => { const key = row?.dataset.chatNodeKey ?? ''; return key.slice(key.indexOf(':') + 1 + parseInt(key, 10)); };
  const tell = (file: FileAsked, from: Element | null) => {
    const at = file.at ?? seqOfRow(from?.closest<HTMLElement>('[data-chat-node-key]')?.dataset.chatNodeKey ?? '', id);
    still.hold();
    onFile!({ ...file, ...(at === undefined ? {} : { at }) });
  };
  const openFile = (address: string, line?: number) => {
    // 地址是 dsh-resource://file/session/<会话>/<路径>，每一段都编过码
    const path = decodeURIComponent(address.split('/').slice(5).join('/')), words = path + (line ? `:${line}` : ''), handed = seat?.handed(path);
    const anchor = clicked;
    if (canFiles.getSnapshot()) tell({ path, line, ...(handed && { ...handed, said: true }) }, anchor);
    else void copyPath(words).then((said) => {
      if (disposed) return;
      seat?.note(said + words);
      showFileNotice(said, words, anchor);
    });
  };
  let unmount: (() => void) | null = null;
  let disposed = false;
  // 他点进了输入框、在里面按过键，还没离开。打开时光标是对话组件自己放进去的，不算
  let typing = false;
  const listening = new AbortController();
  // 对话组件装好、解锁的时候自己把光标放进输入框。人正在别处打字、选着下拉的，还给他；他自己点进来、按 Tab 过来的不算
  let came = -Infinity;
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') came = performance.now(); }, { capture: true, signal: listening.signal });
  container.addEventListener('pointerdown', () => { came = performance.now(); }, { capture: true, signal: listening.signal });
  container.addEventListener('focusin', ({ relatedTarget: was }) => {
    if (was instanceof HTMLElement && !container.contains(was) && was.matches('input, textarea') && performance.now() - came > 300) was.focus({ preventScroll: true });
  }, { signal: listening.signal });
  // 粘贴截图与拖拽图片：收不了图的会话拦下并提示「这个会话收不了图」；能收图的走客户端文件头+大小+张数核验
  const clipboardFilesOf = (dt: DataTransfer | null): File[] => {
    if (!dt) return [];
    const out: File[] = [];
    if (dt.items && dt.items.length > 0) {
      for (const item of [...dt.items]) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) out.push(f);
        }
      }
    }
    if (out.length === 0 && dt.files && dt.files.length > 0) out.push(...dt.files);
    return out;
  };
  container.addEventListener('paste', (e) => {
    const pasted = clipboardFilesOf(e.clipboardData);
    if (pasted.length === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    void intakeImages(pasted);
  }, { capture: true, signal: listening.signal });
  let dragDepth = 0;
  const dropZone = container.parentElement ?? container;
  const setDragging = (on: boolean) => { container.toggleAttribute('data-wm-image-drop', on); };
  dropZone.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth++;
    if (canImages.getSnapshot()) setDragging(true);
  }, { capture: true, signal: listening.signal });
  dropZone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = canImages.getSnapshot() ? 'copy' : 'none';
  }, { capture: true, signal: listening.signal });
  dropZone.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDragging(false);
  }, { capture: true, signal: listening.signal });
  dropZone.addEventListener('drop', (e) => {
    dragDepth = 0;
    setDragging(false);
    const dropped = clipboardFilesOf(e.dataTransfer);
    if (dropped.length === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    void intakeImages(dropped);
  }, { capture: true, signal: listening.signal });
  // 只记消息里点的：看着文件去输入框说一句、点一句现成话，回来还是刚才那一句
  container.addEventListener('click', ({ target }) => { const at = target as Element; if (at.closest('[data-conversation-scroll]') && !at.closest('[data-composer-seat]')) clicked = at; }, { capture: true, signal: listening.signal });
  // 停在最新一句上、一分钟没人碰过、也没选着字的时候，前面的可以收起来：只收离眼前还隔着一屏以上的，他看不出来
  let touched = Date.now();
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) container.addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true, signal: listening.signal });
  const above = () => {
    const chosen = getSelection(), box = container.querySelector('[data-conversation-scroll]');
    if (!box || Date.now() - touched < 60_000 || !container.querySelector('[data-chat-following-tail]') || (chosen && !chosen.isCollapsed && container.contains(chosen.anchorNode))) return null;
    const far = box.getBoundingClientRect().top - box.clientHeight, gone = new Set([...container.querySelectorAll<HTMLElement>('[data-chat-node-key]')]
      .filter((row) => row.getClientRects().length && row.getBoundingClientRect().top < far).map(rowId));
    return (e: SessionEvent) => gone.has(e.content.find((b) => b.type === 'tool-call')?.id ?? `${id}:${e.seq}`);
  };
  /** 眼前露着的是哪几件；整张要重画了，没跟着最新一句的，正看着的那一句留在原来的高度 */
  const eyes = {
    near() {
      const { top = 0, bottom = 0 } = container.querySelector('[data-conversation-scroll]')?.getBoundingClientRect() ?? {};
      return new Set([...container.querySelectorAll<HTMLElement>('[data-chat-node-key]')].flatMap((row) => {
        const at = row.getBoundingClientRect(), seq = at.height > 0 && at.bottom > top && at.top < bottom ? seqOfRow(row.dataset.chatNodeKey ?? '', id) : undefined;
        return seq === undefined ? [] : [seq];
      }));
    },
    steady() { if (!container.querySelector('[data-chat-following-tail]')) still.hold(true); },
  };
  if (desk || tried) for (const type of ['pointerdown', 'keydown', 'focusout']) container.addEventListener(type, (e) => {
    if ((e.target as Element).closest('[data-composer-input]')) typing = type !== 'focusout';
  }, { capture: true, signal: listening.signal });
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    listening.abort();
    still.dispose();
    desk?.close();
    models?.dispose();
    unmount?.();
    seat?.dispose();
    await undo();
  };

  try {
    await use({ name: 'wm.seat.ui-renderer', inject: [...renderer.inject], apply: renderer.apply });
    await use({
      name: 'wm.seat.services',
      apply(ctx: any) {
        for (const [name, value] of Object.entries(standIns(enter, openFile, models, stageImage))) ctx.provide(name, value);
        seat = createSeatSessions<unknown>({
          sessionId: id, datasource, scope: ctx, sendMode, confirmStop, plan, goals, tried, onTask, onChoice, slow, shelf, above, eyes,
          faces: models && { modelSelection: models.face }, canRecall, cannotRecall, onRecalled,
          canImages: !!imagesAllowed,
          resolveDraftImage: (receiptId) => stagedDrafts.get(receiptId),
          dropDraftImage: (receiptId) => { stagedDrafts.delete(receiptId); },
        });
        if (standing) seat.setStanding(standing);
        ctx.provide('sessions', seat.sessions);
      },
    });
    await use(locale);
    // 上游说的 / 指令和 @ 引用在这里都没有；列在队里的都是节点已经收下的；读不到时只说原因，不带代号
    await use(wording({
      conversation: { 'placeholder.default': '说一句', 'queue.sending': '已加入队列' },
      chat: {
        'message.contextInjection': '系统提示', 'chat.loadError': '{message}', 'chat.toBottom': '回到最新',
        'chat.deepDiving': '在干活', 'chat.deepDivingFor': '在干活，用时 {duration}',
      },
      deliverables: { 'presented.preview': '在旁边打开', 'presented.previewCard': '在旁边打开 {name}', 'presented.previewButton': '在旁边打开 {name}' },
      model: { 'trigger.fallback': '换模型', 'trigger.selectAria': '换模型', 'menu.effort': '思考等级', 'effort.providerDefault': '默认', 'error.action': '{message}' },
    }));
    await use(uiSession);
    await use(contextMenu);
    await use(conversation);
    await use(chat);
    await use(tool);
    // 有两样只给它：侧边栏的登记处，这里没有，收下不管；事件的登记，开头没读到的那一轮也数得出
    const apart = root.isolate('sidebarRightTabs').isolate('uiConversation'), { events } = root.get('uiConversation');
    apart.provide('sidebarRightTabs', { register: () => () => {} });
    apart.provide('uiConversation', { events: { register: (rule: any) => events.register(fromHere(rule)) } });
    await use(cards, apart);
    await use({
      name: 'wm.seat.view',
      inject: ['slots', 'uiConversation'],
      apply(ctx: any) {
        ctx.effect(putIcons);
        for (const row of [QUIET_ROW, LEFT_ROW]) ctx.uiConversation.events.register(row);
        // 对话组件要知道会话属于哪个工作区：市场没有工作区，给一个只装着这个会话的
        ctx.slots.provideRoot({
          hooks: { workspaces: constant({ phase: 'ready', items: [{ workspaceId: 'wm-seat', title: name, cwd: '', sessionIds: [id] }] }) },
          keyedHooks: { workspaceAccess: () => constant(undefined) },
        });
        /** 只声明 `main`，把对话面板放进去；写着的文件点得开点不开，下面每一段正文和工具步骤都问它 */
        const cuts = { cuts: seat!.cuts, readOn: seat!.readOn };
        const Frame = ({ renderSlot }: { renderSlot: (name: string, p: object, o: { entryKey: string }) => React.ReactNode }) => {
          const can = React.useSyncExternalStore(canFiles.subscribe, canFiles.getSnapshot);
          const notice = React.useSyncExternalStore(fileNotice.subscribe, fileNotice.getSnapshot);
          const frameRef = React.useRef<HTMLDivElement>(null);
          React.useEffect(() => {
            const rootEl = frameRef.current;
            if (!rootEl) return;
            const syncTitles = () => {
              for (const btn of rootEl.querySelectorAll('button[class*=fileLink]')) {
                if (!can) {
                  if (btn.getAttribute('title') !== fileHint) btn.setAttribute('title', fileHint);
                } else if (btn.getAttribute('title') === fileHint) {
                  btn.removeAttribute('title');
                }
              }
            };
            syncTitles();
            const obs = new MutationObserver(syncTitles);
            obs.observe(rootEl, { childList: true, subtree: true });
            return () => obs.disconnect();
          }, [can]);
          return React.createElement(CutContext.Provider, { value: cuts }, React.createElement(FileOpenContext.Provider, { value: can ? tell : undefined },
            React.createElement(FileHintContext.Provider, { value: fileHint }, React.createElement(FileNoticeContext.Provider, { value: showFileNotice },
              React.createElement('div', { ref: frameRef, 'data-testid': 'seat-conversation-frame', 'data-files-off': can ? undefined : '1' },
                renderSlot('main', {}, { entryKey: 'conversation' }),
                React.createElement(FileNoticeToast, { notice, onClose: clearFileNotice }))))));
        };
        ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } }, Frame);
        /** 上游留好的插口；同一个口登记了两份，priority 小的那份画出来 */
        const put = (name: string, how: object, part: unknown) => ctx.slots.inject(name, () => ctx.slots.register({ name, ...how }, part));
        put('conversation.chat.user.before', { id: 'wm.who', select: ({ source }: { source?: { who?: string } | null }) => (source?.who ? source : null) }, Who);
        put('conversation.user.text.node', { key: 'text' }, LongText);
        put('conversation.chat.assistant-actions', { id: 'wm.untimed', order: 0 }, Untimed);
        const say = (text: string) => seat!.binding.session.prompt([{ type: 'text', text }], 'queue');
        const putDraft = (words: string, restoredFiles?: readonly File[]) => {
          if (words) edit((draft) => (draft.trim() ? `${draft.trimEnd()}\n${words}` : words));
          if (restoredFiles?.length) void intakeImages(restoredFiles);
        };
        put('conversation.input.dock', { id: 'wm.queue', order: 12, inject: () => ({
          looking,
          recall: (said: string) => seat!.recall(said, read, (words: string) => { write(words); focus(); }, (restoredFiles) => intakeImages(restoredFiles)),
          putDraft,
          again: (said: string) => seat!.again(said),
          clearRecall: () => seat!.clearRecallNotice(),
        }) }, QueueLine);
        put('conversation.input.left', { id: 'wm.image-pick', order: 1, inject: () => ({ canImages, count: draftImageCount, onPick: (picked: readonly File[]) => { void intakeImages(picked); } }) }, ImagePickButton);
        put('conversation.input.attachments', { id: 'wm.image-tray', inject: () => ({ bindBridge }) }, ImageDraftTray);
        put('conversation.chat.user.images', { id: 'wm.user-images' }, UserMessageImages);
        put('conversation.input.dock', { id: 'wm.say', order: 10, inject: () => ({ say, edit: onAim, giveUp: () => seat!.giveUp(), back: (words: string) => { putDraft(words); seat!.forget(); }, past, clear: () => { write(''); tried?.drop(); focus(); } }) }, SayLine);
        if (desk) put('conversation.input.dock', { id: 'wm.draft', order: 11, inject: () => ({ desk }) }, DraftLine);
        if (onChoose) put('conversation.input.dock', { id: 'wm.choice', order: 9, inject: () => ({ choose: onChoose }) }, ChoiceLine);
        put('conversation.chat.node', { key: QUIET_ROW.kind }, () => null);
        put('conversation.chat.node', { key: LEFT_ROW.kind }, Left);
        if (models) put('conversation.input.model.options', { id: 'wm.after', order: 0, inject: () => ({ after: models.after }) }, ModelAfter);
      },
    });
    unmount = root.get('uiRenderer').mount(container) as () => void;
  } catch (e) {
    await dispose();
    throw e;
  }
  /** 模型那一处现在怎么摆。官方组件头一次要用时才装，装上了就留着；不能在这里换的，在它前面放市场自己的一行（一个口登记了两份，priority 小的画出来） */
  const placed = store<ModelSeat | null>(null);
  let line: { dispose: () => Promise<void> } | null = null, picker = false, laying = Promise.resolve();
  const lay = async () => {
    const pick = () => !disposed && !!placed.getSnapshot()?.pick, had = picker;
    if (pick() && !picker) {
      const selection = await plugin('@deepseek-ai/dsh-client-ui-model-selection', () => import('@deepseek-ai/dsh-client-ui-model-selection/client' as string));
      if (!pick()) return;
      await use(selection);
      picker = true;
    }
    if (pick()) {
      const own = line;
      line = null;
      if (own) {
        fibers.splice(fibers.indexOf(own), 1);
        // 早就装着的，它记着的是盖上以前问的那一回，多半没读到。刚装的自己会去问
        if (had) models!.renew();
        await own.dispose();
      }
      return;
    }
    if (disposed || line) return;
    line = root.plugin({
      name: 'wm.seat.model', inject: ['slots'],
      apply(ctx: any) { ctx.slots.inject('conversation.input.model', () => ctx.slots.register({ name: 'conversation.input.model', priority: -1, inject: () => ({ uses, seat: placed }) }, ModelLine)); },
    });
    fibers.push(line!);
  };
  const setModel = (now: ModelSeat | null) => {
    placed.set(now);
    // 菜单没装上（多半是市场刚更新过，旧的那一份文件没了）：照样写着用的是哪个
    laying = laying.then(lay).catch(() => { placed.set({ title: '换模型的菜单没装上，刷新这一页再试' }); return lay(); });
  };
  const refresh = (quiet?: boolean) => seat!.refresh(quiet);
  const input = root.get('conversation').input.for(seat!.binding.ctx);
  const read = (): string => input.state.getSnapshot().draft, write = (text: string) => input.setDraft(text), focus = () => input.focus();
  const edit = (change: (draft: string) => string) => { write(change(read())); focus(); };
  const stop = async () => {
    const r = await seat!.binding.session.cancel();
    return r.ok ? { ok: true, text: r.value.text } : { ok: false, text: r.error.message };
  };
  /** 刚画出来的那一行可能还没进页面：一拍一拍等它 */
  const beat = () => new Promise<void>((go) => { setTimeout(go, 16); });
  let looked: ReturnType<typeof setTimeout> | undefined;
  const reveal = async (spot: Spot, signal: AbortSignal): Promise<boolean> => {
    const seq = await seat!.seek(spot, signal), off = () => disposed || signal.aborted;
    const drawn = () => [...container.querySelectorAll<HTMLElement>('[data-chat-node-key]')].find((row) => seqOfRow(row.dataset.chatNodeKey ?? '', id) === seq);
    for (let left = 120; seq !== undefined && !off() && !drawn() && left; left--) await beat();
    const its = seq === undefined || off() ? undefined : drawn(), turn = its?.dataset.chatTurn;
    if (!its) return false;
    const round = turn === undefined ? [] : [...container.querySelectorAll<HTMLElement>(`[data-chat-turn="${CSS.escape(turn)}"]`)];
    const at = (spot.seq === undefined ? undefined : round.find((row) => row.getClientRects().length && row.clientHeight)) ?? its, box = container.querySelector('[data-conversation-scroll]')!;
    still.release();
    box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
    // 做完的那一轮，步骤是收着的：照浏览器「在页面里查找」翻到收着的一段那样叫它展开。展开的工夫里，这一句按在原处
    clicked = at; still.hold();
    round.find((row) => row.hasAttribute('hidden'))?.dispatchEvent(new Event('beforematch'));
    clearTimeout(looked);
    for (const was of container.querySelectorAll('[data-wm-looked]')) was.removeAttribute('data-wm-looked');
    at.setAttribute('data-wm-looked', '');
    looked = setTimeout(() => at.removeAttribute('data-wm-looked'), 1_600);
    return true;
  };
  await refresh();
  if (!disposed) desk?.open({
    read, focus, typing: () => typing, subscribe: (on) => input.state.subscribe(on),
    // 放进去的话他还没看过：长的从头一行开始露。对话组件写完会把末尾的光标滚进来，等它滚完这一帧再滚回去
    write: (text) => { write(text); requestAnimationFrame(() => container.querySelector('[data-input-scroll]')?.scrollTo(0, 0)); },
  });
  /** 框里的字变了、记录读到了新的，都重看一遍。他自己清空了的就不记了；正在送、正等着他去点「允许」，那一行先让开 */
  const lookPast = () => {
    if (disposed) return;
    const { draft, phase } = input.state.getSnapshot();
    if (phase === 'plain' && typing && !draft.trim()) tried!.drop();
    const now = phase !== 'plain' || seat!.binding.session.getSnapshot().confirm !== null ? null : seat!.past(draft, draftImageCount.getSnapshot()), was = past.getSnapshot();
    if (now?.text !== was?.text || now?.there !== was?.there) past.set(now);
  };
  if (!disposed && tried) { for (const from of [input.state, seat!.binding.session, draftImageCount]) from.subscribe(lookPast); lookPast(); }
  return {
    refresh, stop, dispose,
    setSendMode: (mode) => enter.set({ value: { busyEnter: mode } }),
    edit,
    setStanding: (now) => seat!.setStanding(now),
    setChoice: (choice) => seat!.setChoice(choice),
    setAiming: (on) => seat!.setAiming(on),
    aimed: (text, words, was) => seat!.aimed(text, words, was),
    aimIs: (text) => seat!.aimIs(text),
    setModel,
    setFiles: (can) => { canFiles.set(can && !!onFile); if (can && onFile) clearFileNotice(); },
    setRecall: (can, cannot) => seat!.setRecall(can, cannot),
    setImages: (can) => { canImages.set(can); seat!.setImages(can); },
    hold: () => still.hold(),
    reveal,
    setUnsent: (why) => seat!.fail(why.text, read(), why.unsure),
    state: seat!.binding.session,
    copy: writeClipboard,
  };
}
