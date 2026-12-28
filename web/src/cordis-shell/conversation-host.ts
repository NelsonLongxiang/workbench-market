/**
 * #1107 D2：DSH 对话界面的宿主。给一个容器和一个会话（席位会话、各节点上的会话），装一份独立的 Cordis 上下文：
 *
 * - 上游原样的 `ui-renderer`、`client-locale`、`ui-session`、`ui-context-menu`、`ui-conversation`（输入框）、`ui-chat`（消息列表）、
 *   `ui-tool`（它调的每个工具：命令和输出、改了哪几行、查了什么）；能在这里换模型的，另装 `ui-model-selection`（输入框旁边选模型和思考等级的菜单）；
 * - 它们要的其它服务由市场给：`sessions` 是 seat-conversation/sessions.ts（接现有席位会话接口），换模型的几样是 seat-conversation/models.ts，
 *   远程通道、配置、文件上传、工作区这些没有对应物的给空实现；
 * - 一个只声明 `main` 插槽的最小外框（上游的整套应用框架不引）；
 * - 上游留好的插口里放市场自己的几小块（seat-conversation/ChatParts.tsx），颜色和字号照 dsh-theme.css。
 *
 * 换会话＝dispose 后按新的再装一次，包本身一页里只执行一次。只由页面按需 import：这个文件往下的依赖都不进首屏。
 */
import { Context } from '@deepseek-ai/cordis';
import { createSnapshotStore, defineStore, notifySubscribers } from '@deepseek-ai/dsh-client-store';
import * as DshUiPrimitives from '@deepseek-ai/dsh-client-ui-primitives';
import Schema from '@deepseek-ai/schemastery';
import { defaultRangeExtractor, elementScroll, observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import * as React from 'react';
import * as ReactDom from 'react-dom';
import * as ReactDomClient from 'react-dom/client';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import { array, boolean, enum as zodEnum, number, object, string } from 'zod';

import { createSeatConversationDataSource, type ConversationDataSource } from './conversation-datasource.ts';
import { captureDshFactory, DSH_CORDIS, DSH_UI_SLOTS, loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';
import './dsh-theme.css';
import { AnswerText, copyPath, DraftLine, Left, LongText, ModelAfter, ModelLine, SayLine, TaskAnswer, Untimed, Who, type ModelSeat } from './seat-conversation/ChatParts.tsx';
import { ChoiceLine, type Choose } from './seat-conversation/ChoiceCard.tsx';
import type { Desk } from './seat-conversation/drafts.ts';
import { LEFT_ROW, QUIET_ROW } from './seat-conversation/events.ts';
import { createModels, type ModelAccess } from './seat-conversation/models.ts';
import { createSeatSessions, store, type Observable, type SeatSnapshot, type Standing } from './seat-conversation/sessions.ts';
import type { Choice } from '../choice-view.ts';
import type { SeatTarget, SessionEvent } from '../seat-session.ts';
import { usesText } from '../session-model.ts';
import type { Plan, TaskSaid } from '../sessions-view.ts';
import type { Shelf } from '../unseen.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游插件之间的服务类型不引进来（api 类包会带进 DSH 运行时） */
type Plugin = { name: string; inject?: any; apply: (ctx: any) => unknown };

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
  readonly plan?: (text: string, goal: boolean) => Plan;
  /** 智能体替他拟好、等他发的话往哪放。只有「会话」页有 */
  readonly desk?: Desk;
  /** 它自己写的「当前任务」由页面另外摆出来：读到了更新的一份、没有了都说一声，话里的那几行收成一行。不给就照原样写在话里 */
  readonly onTask?: (task: TaskSaid | undefined) => void;
  /** 它停下来让人选：认出来、有变化都说一声，页面定了再用 setChoice 摆出来；点了哪一样，写进输入框也由页面办（onChoose）。只有「会话」页有 */
  readonly onChoice?: (choice: Choice | null) => void;
  readonly onChoose?: Choose;
  /** 去那台的线路很慢：打开时只读一页，更早的由人往前翻，平常只要新的 */
  readonly slow?: boolean;
  /** 说出去了、还没在会话里看到的几句记在哪。只有「会话」页有 */
  readonly shelf?: Shelf;
  /** 看有哪些模型、换成哪一个。只有节点自己的 DSH 会话给；摆不摆由页面定（setModel） */
  readonly models?: ModelAccess;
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
  /** 「发出」旁边写着用哪个模型的那一处怎么摆：能在这里换（pick）、只写着、旁边放一个开通的按钮；null 是不摆。换了摆法，框里没发的字还在 */
  readonly setModel: (seat: ModelSeat | null) => void;
  /** 先写好的第一句没说成，字放进了输入框（edit）：写明为什么 */
  readonly setUnsent: (why: string) => void;
  /** 窗口里现在的样子：它有没有停着的目标（goal）、那台把他从这里说的话当成谁说的（voice） */
  readonly state: Observable<SeatSnapshot>;
  /** 放进剪贴板，按 http 打开的也行。返回放成了没有 */
  readonly copy: (text: string) => Promise<boolean>;
  readonly dispose: () => Promise<void>;
}

/** 应用首屏也在用的模块只点名成员（见 dsh-ui-renderer-loader.ts）；只有这里用的给整包 */
const SHARED: Record<string, unknown> = {
  '@deepseek-ai/cordis': DSH_CORDIS,
  '@deepseek-ai/dsh-client-store': { createSnapshotStore, defineStore, notifySubscribers },
  '@deepseek-ai/dsh-client-ui-slots': DSH_UI_SLOTS,
  '@deepseek-ai/dsh-client-ui-primitives': DshUiPrimitives,
  // 上游按 CommonJS 默认导入取它：整个模块就是默认值
  '@deepseek-ai/schemastery': Schema,
  '@tanstack/react-virtual': { defaultRangeExtractor, elementScroll, observeElementOffset, useVirtualizer },
  react: React,
  'react-dom': ReactDom,
  'react-dom/client': ReactDomClient,
  'react/jsx-runtime': ReactJsxRuntime,
  zod: { z: { array, boolean, enum: zodEnum, number, object, string } },
};

/** 执行过的包，按换没换正文组件分开记。一页里只执行一次，每个窗口各自 apply，上游就是这么用的。每开一个窗口都重新执行，
 *  它带的编辑器每次往 window 上挂一个监听、从不摘，那一整份就一直留着，换一次会话多占约 0.4 MB */
const installed = new Map<unknown, Map<string, Promise<Plugin>>>();
/** `MarkdownText`：这个包画正文用哪个组件，不给就用上游的 */
function plugin(id: string, importer: () => Promise<unknown>, MarkdownText?: unknown): Promise<Plugin> {
  const those = installed.get(MarkdownText) ?? new Map<string, Promise<Plugin>>();
  installed.set(MarkdownText, those);
  let ready = those.get(id);
  if (!ready) {
    those.set(id, (ready = install(id, importer, MarkdownText)));
    ready.catch(() => those.delete(id));
  }
  return ready;
}

async function install(id: string, importer: () => Promise<unknown>, MarkdownText?: unknown): Promise<Plugin> {
  const factory = await captureDshFactory(id, importer);
  const given: Record<string, unknown> = MarkdownText ? { ...SHARED, '@deepseek-ai/dsh-client-ui-primitives': { ...DshUiPrimitives, MarkdownText } } : SHARED;
  const require = (specifier: string) => {
    if (!(specifier in given)) throw new Error(`unexpected dependency requested by ${id}: ${specifier}`);
    return given[specifier];
  };
  // 上游样式里的图片（在跑的时候那条鲸鱼）：这里装的不都是 DSH 的会话，不画
  const exports = factory(Object.assign(require, { asset: () => 'data:,' })) as { inject?: unknown; apply?: Plugin['apply'] } | null;
  if (!exports || typeof exports.apply !== 'function') throw new Error(`${id}/client returned an incomplete module surface`);
  return { name: id, inject: exports.inject, apply: exports.apply };
}

const constant = <T>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} });

/** 消息列表怎么摆照上游的缺省：正在办的一轮一步一行平铺，办完的收成一行、说过的话都留着。用了多少令牌不列，节点没给 */
const CHAT = { performanceUsage: 'compact' };

/** 市场没有对应物的服务：给最小的空实现，凡是会写东西的一律如实说不支持。enter：输入框自己的设置（在干活时回车怎么发）；openFile：点了一步里的文件路径；models：换模型的几样 */
function standIns(enter: object, openFile: (address: string, line?: number) => void, models?: ReturnType<typeof createModels>) {
  const form = { ...constant({ value: undefined }), set: async () => {} };
  const refuse = async () => { throw new Error('席位会话不支持上传文件'); };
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
    fileUpload: { upload: refuse, uploadImage: refuse },
    uiWorkspace: { openWorkspace: () => {}, openSession: () => {} },
    // 快捷键不接管：市场页面有自己的
    shortcuts: { catalog: constant([]), describeBinding: () => ({ keys: [] }), registerFixed: () => () => {}, observeFixedInput: () => () => {} },
  };
}

/** DSH 的图标都写成「引用页面里那张图标表」，那张表由它的主题包放进页面。这里没有那个包，自己放；不放就是一个个空按钮 */
function putIcons(): () => void {
  const sheet = document.createElement('div');
  sheet.hidden = true;
  sheet.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${Object.entries(DshUiPrimitives.ICON_SYMBOLS)
    .map(([id, svg]) => svg.replace(/^<svg /, `<symbol id="${id}" `).replace(/<\/svg>$/, '</symbol>')).join('')}</svg>`;
  document.body.prepend(sheet);
  return () => sheet.remove();
}

/** 只声明 `main`，把对话面板放进去 */
function Frame(props: { renderSlot: (name: string, p: object, o: { entryKey: string }) => React.ReactNode }) {
  return React.createElement('div', { 'data-testid': 'seat-conversation-frame' }, props.renderSlot('main', {}, { entryKey: 'conversation' }));
}

export const mountSeatConversation = (container: HTMLElement, target: SeatTarget): Promise<MountedConversation> =>
  mountConversation(container, { id: target.seat_id, name: '席位', datasource: createSeatConversationDataSource(target) });

export async function mountConversation(container: HTMLElement, { id, name, datasource: source, standing, confirmStop, plan, desk, onTask, onChoice, onChoose, slow, shelf, models: access }: ConversationOptions): Promise<MountedConversation> {
  const renderer = await loadDshUiRenderer();
  const locale = await plugin('@deepseek-ai/dsh-client-locale', () => import('@deepseek-ai/dsh-client-locale/client' as string));
  const uiSession = await plugin('@deepseek-ai/dsh-client-ui-session', () => import('@deepseek-ai/dsh-client-ui-session/client' as string));
  const contextMenu = await plugin('@deepseek-ai/dsh-client-ui-context-menu', () => import('@deepseek-ai/dsh-client-ui-context-menu/client' as string));
  const conversation = await plugin('@deepseek-ai/dsh-client-ui-conversation', () => import('@deepseek-ai/dsh-client-ui-conversation/client' as string));
  // 它写的正文、工具查回来的东西，都经 AnswerText 画
  const chat = await plugin('@deepseek-ai/dsh-client-ui-chat', () => import('@deepseek-ai/dsh-client-ui-chat/client' as string), onTask ? TaskAnswer : AnswerText);
  const tool = await plugin('@deepseek-ai/dsh-client-ui-tool', () => import('@deepseek-ai/dsh-client-ui-tool/client' as string), AnswerText);

  const root = new Context() as any;
  const fibers: Array<{ dispose: () => Promise<void> }> = [];
  const use = async (p: Plugin) => {
    const fiber = root.plugin(p);
    fibers.push(fiber);
    await fiber.await();
  };
  let seat: ReturnType<typeof createSeatSessions<unknown>> | null = null;
  const models = access && createModels(access, (words) => seat?.note(words));
  /** 它在用哪个模型：哪一家的会话，最新一页都带着；没说的是旧版本 */
  const uses = store('');
  const datasource: ConversationDataSource = {
    ...source,
    async readPage(ask, signal) {
      const at = Date.now(), page = await source.readPage(ask, signal), { model, effort } = page.now ?? {};
      if (page.now) { uses.set(model ? usesText({ model, effort }) : ''); models?.hear({ model, effort }, at); }
      return page;
    },
  };
  /** 知道在不在干活的：选了什么写进对话组件的设置，它按在不在干活定，按钮的说法跟着变。不知道的：选了什么就一直按什么发 */
  const enter = createSnapshotStore({ value: { busyEnter: 'queue' as 'queue' | 'steer' } });
  const sendMode = () => (standing ? undefined : enter.getSnapshot().value.busyEnter);
  const openFile = (address: string, line?: number) => {
    // 地址是 dsh-resource://file/session/<会话>/<路径>，每一段都编过码
    const path = decodeURIComponent(address.split('/').slice(5).join('/')) + (line ? `:${line}` : '');
    void copyPath(path).then((words) => seat?.note(words + path));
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
  // 停在最新一句上、一分钟没人碰过、也没选着字的时候，前面的可以收起来：只收离眼前还隔着一屏以上的，他看不出来
  let touched = Date.now();
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) container.addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true, signal: listening.signal });
  const above = () => {
    const chosen = getSelection(), box = container.querySelector('[data-conversation-scroll]');
    if (!box || Date.now() - touched < 60_000 || !container.querySelector('[data-chat-following-tail]') || (chosen && !chosen.isCollapsed && container.contains(chosen.anchorNode))) return null;
    // 一行的键是「几个字的种类：种类、是哪一件」
    const far = box.getBoundingClientRect().top - box.clientHeight, gone = new Set([...container.querySelectorAll<HTMLElement>('[data-chat-node-key]')]
      .filter((row) => row.getClientRects().length && row.getBoundingClientRect().top < far).map(({ dataset: { chatNodeKey: key = '' } }) => key.slice(key.indexOf(':') + 1 + parseInt(key, 10))));
    return (e: SessionEvent) => gone.has(e.content.find((b) => b.type === 'tool-call')?.id ?? `${id}:${e.seq}`);
  };
  if (desk) for (const type of ['pointerdown', 'keydown', 'focusout']) container.addEventListener(type, (e) => {
    if ((e.target as Element).closest('[data-composer-input]')) typing = type !== 'focusout';
  }, { capture: true, signal: listening.signal });
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    listening.abort();
    desk?.close();
    models?.dispose();
    unmount?.();
    seat?.dispose();
    for (const fiber of fibers.reverse()) await fiber.dispose();
  };

  try {
    await use({ name: 'wm.seat.ui-renderer', inject: [...renderer.inject], apply: renderer.apply });
    await use({
      name: 'wm.seat.services',
      apply(ctx: any) {
        for (const [name, value] of Object.entries(standIns(enter, openFile, models))) ctx.provide(name, value);
        seat = createSeatSessions<unknown>({ sessionId: id, datasource, scope: ctx, sendMode, confirmStop, plan, onTask, onChoice, slow, shelf, above, faces: models && { modelSelection: models.face } });
        if (standing) seat.setStanding(standing);
        ctx.provide('sessions', seat.sessions);
      },
    });
    await use(locale);
    // 市场页面是中文的，不跟浏览器语言走。换掉的几句：上游说的 / 指令和 @ 引用在这里都没有；列在队里的都是节点已经收下的；读不到时只说原因，不带代号
    await use({
      name: 'wm.seat.language',
      inject: ['locale'],
      apply(ctx: any) {
        ctx.effect(() => ctx.locale.addLanguage({ id: 'zh-market', label: '中文（工作台市场）', fallback: 'zh' }));
        ctx.effect(() => ctx.locale.register('conversation', 'zh-market', { 'placeholder.default': '说一句', 'queue.sending': '已加入队列' }));
        ctx.effect(() => ctx.locale.register('chat', 'zh-market', {
          'message.contextInjection': '系统提示', 'chat.loadError': '{message}', 'chat.toBottom': '回到最新',
          'chat.deepDiving': '在干活', 'chat.deepDivingFor': '在干活，用时 {duration}',
        }));
        ctx.effect(() => ctx.locale.register('model', 'zh-market', {
          'trigger.fallback': '换模型', 'trigger.selectAria': '换模型', 'menu.effort': '思考等级', 'effort.providerDefault': '默认', 'error.action': '{message}',
        }));
        ctx.locale.setLocale('zh-market');
      },
    });
    await use(uiSession);
    await use(contextMenu);
    await use(conversation);
    await use(chat);
    await use(tool);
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
        ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } }, Frame);
        /** 上游留好的插口；同一个口登记了两份，priority 小的那份画出来 */
        const put = (name: string, how: object, part: unknown) => ctx.slots.inject(name, () => ctx.slots.register({ name, ...how }, part));
        put('conversation.chat.user.before', { id: 'wm.who', select: ({ source }: { source?: { who?: string } | null }) => (source?.who ? source : null) }, Who);
        put('conversation.user.text.node', { key: 'text' }, LongText);
        put('conversation.chat.assistant-actions', { id: 'wm.untimed', order: 0 }, Untimed);
        const say = (text: string) => seat!.binding.session.prompt([{ type: 'text', text }], 'queue');
        put('conversation.input.dock', { id: 'wm.say', order: 10, inject: () => ({ say, giveUp: () => seat!.giveUp(), back: (words: string) => { edit((draft) => (draft.trim() ? `${draft.trimEnd()}\n${words}` : words)); seat!.forget(); } }) }, SayLine);
        if (desk) put('conversation.input.dock', { id: 'wm.draft', order: 11, inject: () => ({ desk }) }, DraftLine);
        if (onChoose) put('conversation.input.dock', { id: 'wm.choice', order: 9, inject: () => ({ choose: onChoose }) }, ChoiceLine);
        put('conversation.chat.node', { key: QUIET_ROW.kind }, () => null);
        put('conversation.chat.node', { key: LEFT_ROW.kind }, Left);
        put('conversation.input.model.options', { id: 'wm.after', order: 0 }, ModelAfter);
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
  await refresh();
  if (!disposed) desk?.open({
    read, focus, typing: () => typing, subscribe: (on) => input.state.subscribe(on),
    // 放进去的话他还没看过：长的从头一行开始露。对话组件写完会把末尾的光标滚进来，等它滚完这一帧再滚回去
    write: (text) => { write(text); requestAnimationFrame(() => container.querySelector('[data-input-scroll]')?.scrollTo(0, 0)); },
  });
  return {
    refresh, stop, dispose,
    setSendMode: (mode) => enter.set({ value: { busyEnter: mode } }),
    edit,
    setStanding: (now) => seat!.setStanding(now),
    setChoice: (choice) => seat!.setChoice(choice),
    setModel,
    setUnsent: (why) => seat!.fail(why),
    state: seat!.binding.session,
    copy: DshUiPrimitives.writeClipboard,
  };
}
