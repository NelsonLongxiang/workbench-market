/**
 * 会话页「机器」面板纯函数视图模型（TASK-197 / FIRST-203 方案 B · 路径 2）：
 * - 按 machine.id 合并多节点与历史库里的采样，WSL 不覆盖外层 Windows 整机数，hosts 按 home 并集；
 * - 机器名优先用市场里起的名字（节点对应工作台名 / 节点名 / 会话页已有短地名），悬停看全名；
 * - 整机内存过 90% 或 DSH 达上限九成标红，整机过 80% 或过 DSH 不再叫醒线标橙；按钮数字为 0 时不显示；
 * - 超过 40 分钟未报显示「<HH:MM> 以后没报」，绝不画 0 或拿旧数当现在的；
 * - 「现在叫不醒别的会话」只留在总览行，详情里只写数，且写「DSH 服务内存」与「过了 X.X GB 就叫不醒别的会话」；
 * - 会话按内存从大到小排，同 group 的 shared 只算一次并合为「N 个会话共用」，睡着的 DSH 写「睡着，不占」，窗口关掉了的写「没开着，不占」。
 */
import { deskPlace, isClosed, placesOf, type NodeList, type Row } from './sessions-view.ts';

export const MACHINE_STALE_MS = 40 * 60_000;
/** 机器历史最多每分钟自动读一次；只在面板打开且页面可见时触发。 */
export const MACHINE_HISTORY_MIN_INTERVAL_MS = 60_000;

export interface MachineHistoryGate {
  /** 尝试触发一次历史读取；仅在面板打开、页面在前台、节点可用、未在途且满间隔（或手动强制刷新）时执行。 */
  request(opts: { open: boolean; hidden: boolean; unavailable?: boolean; force?: boolean; now?: number }): boolean;
  /** 实际发起的请求次数。 */
  readonly calls: number;
}

/** 机器历史读取节流闸门：角标改用清单自带数，历史只在面板打开时按需读，最多 1 分钟 1 次，后台不读。 */
export function createMachineHistoryGate(
  load: () => Promise<void> | void,
  minIntervalMs = MACHINE_HISTORY_MIN_INTERVAL_MS,
): MachineHistoryGate {
  let lastAt = -Infinity;
  let inFlight = false;
  let calls = 0;
  return {
    get calls() { return calls; },
    request({ open, hidden, unavailable = false, force = false, now = Date.now() }) {
      if (!open || hidden || unavailable || inFlight) return false;
      if (!force && now - lastAt < minIntervalMs) return false;
      lastAt = now;
      calls += 1;
      inFlight = true;
      void Promise.resolve(load()).finally(() => { inFlight = false; });
      return true;
    },
  };
}

export type MachineSystem = 'windows' | 'mac' | 'linux' | 'wsl';
export type SessionMemoryHow = 'measured' | 'shared' | 'estimate';

export interface SessionMemory {
  mib: number;
  how: SessionMemoryHow;
  group?: string;
}

export interface MachineCpuStat {
  pct: number;
  cores: number;
  minutes: number;
}

export interface MachineMemoryStat {
  usedMiB: number;
  totalMiB: number;
}

export interface MachineHostStat {
  home: string;
  rssMiB: number;
  heapUsedMiB: number;
  heapLimitMiB: number;
  wakeLineMiB: number;
}

export interface MachineStat {
  id: string;
  name: string;
  system: MachineSystem;
  at: number;
  cpu?: MachineCpuStat;
  memory?: MachineMemoryStat;
  hosts?: MachineHostStat[];
}

export interface MachineHistoryPoint {
  at: number;
  cpu_pct?: number;
  mem_used_mib?: number;
  mem_total_mib?: number;
  dsh_used_mib?: number;
  dsh_limit_mib?: number;
  dsh_wake_mib?: number;
}

export type MachineTone = 'danger' | 'warn' | 'ok' | 'stale';

export interface MachineSessionItem {
  key: string;
  kind: 'measured' | 'shared' | 'estimate' | 'asleep' | 'unknown';
  harness: string;
  name: string;
  memText: string;
  mib: number;
  /** 点这一行直接打开的会话；shared 组默认打开最活跃的一条，并附带全部成员供展开或直达。 */
  row: Row;
  groupRows?: readonly Row[];
}

export interface MachineDshView {
  home: string;
  usedMiB: number;
  limitMiB: number;
  wakeLineMiB: number;
  rssMiB: number;
  pct: number;
  wakePct: number;
  overWake: boolean;
  tone: 'danger' | 'warn' | 'ok';
  /** 永远动态读自 wakeLineMiB，绝不写死，也不出现 heapSizeLimitMiB 或「服务堆内存」。 */
  wakeNote: string;
}

export interface MachineCardModel {
  id: string;
  displayName: string;
  fullTitle: string;
  system: MachineSystem;
  at: number;
  sampledClock: string;
  stale: boolean;
  staleText?: string;
  tone: MachineTone;
  statusLabel: string;
  /** 只在总览行展示的一句说明（如「现在叫不醒别的会话」）；详情不重复这句。 */
  overviewNote: string;
  /** 总览行右侧紧凑数值与进度条（0..100），失联时为 null。 */
  overviewMeter: { text: string; pct: number; wakePct?: number; tone: 'danger' | 'warn' | 'ok' } | null;
  cpu?: { pct: number; cores: number; minutes: number };
  memory?: { usedMiB: number; totalMiB: number; pct: number };
  dshHosts: readonly MachineDshView[];
  primaryDsh?: MachineDshView;
  history: readonly MachineHistoryPoint[];
  sessions: readonly MachineSessionItem[];
  activeSessionCount: number;
  /** 唯一汇总占用（shared 同 group 只算一次），用于排序与参考。 */
  sessionTotalMiB: number;
  /** 内部排序用，越高越靠前。 */
  fillScore: number;
}

/** MiB 格式化为带单位的易读数字：>= 1024 MiB 写 X.X GB，< 1024 MiB 写整数 MB。 */
export function formatMiB(mib: number): string {
  if (!Number.isFinite(mib) || mib < 0) return '—';
  if (mib >= 1024) return `${(mib / 1024).toFixed(1)} GB`;
  return `${Math.round(mib)} MB`;
}

/** 以 GB（一位小数）格式化，用于「已用 / 总共 GB」与「过了 X.X GB 就叫不醒别的会话」。 */
export function formatGiBNumber(mib: number): string {
  if (!Number.isFinite(mib) || mib < 0) return '0.0';
  return (mib / 1024).toFixed(1);
}

/** 本地时钟 HH:MM。 */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 合并同 machine.id 的两条采样：非 wsl 优先，cpu/memory 取最新非 wsl，hosts 按 home 并集取最新。 */
export function mergeStats(a: MachineStat, b: MachineStat): MachineStat {
  const newer = b.at >= a.at ? b : a;
  const older = newer === b ? a : b;
  const system: MachineSystem = a.system !== 'wsl' && b.system === 'wsl'
    ? a.system
    : b.system !== 'wsl' && a.system === 'wsl'
      ? b.system
      : newer.system;
  const name = a.system !== 'wsl' && b.system === 'wsl'
    ? a.name
    : b.system !== 'wsl' && a.system === 'wsl'
      ? b.name
      : newer.name;
  const cpu = newer.system !== 'wsl' && newer.cpu ? newer.cpu : older.system !== 'wsl' ? older.cpu : undefined;
  const memory = newer.system !== 'wsl' && newer.memory ? newer.memory : older.system !== 'wsl' ? older.memory : undefined;
  const hosts = new Map<string, MachineHostStat>();
  for (const h of older.hosts ?? []) hosts.set(h.home, h);
  for (const h of newer.hosts ?? []) hosts.set(h.home, h);
  const hostList = [...hosts.values()];
  return {
    id: a.id,
    name,
    system,
    at: Math.max(a.at, b.at),
    ...(cpu ? { cpu } : {}),
    ...(memory ? { memory } : {}),
    ...(hostList.length ? { hosts: hostList } : {}),
  };
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10));
}

function dshHostView(h: MachineHostStat): MachineDshView {
  const pct = clampPct((h.heapUsedMiB / h.heapLimitMiB) * 100);
  const wakePct = clampPct((h.wakeLineMiB / h.heapLimitMiB) * 100);
  const overWake = h.heapUsedMiB >= h.wakeLineMiB;
  const tone: 'danger' | 'warn' | 'ok' = pct >= 90 ? 'danger' : overWake ? 'warn' : 'ok';
  return {
    home: h.home,
    usedMiB: h.heapUsedMiB,
    limitMiB: h.heapLimitMiB,
    wakeLineMiB: h.wakeLineMiB,
    rssMiB: h.rssMiB,
    pct,
    wakePct,
    overWake,
    tone,
    wakeNote: `过了 ${formatGiBNumber(h.wakeLineMiB)} GB 就叫不醒别的会话`,
  };
}

/** 构造一台机器上的会话内存清单：shared 同 group 只算一次并合为一行；睡着的 DSH 写「睡着，不占」、窗口关掉了的写「没开着，不占」，排在后面。 */
export function buildMachineSessions(rows: readonly Row[]): { items: MachineSessionItem[]; activeCount: number; totalMiB: number } {
  const items: MachineSessionItem[] = [];
  const sharedGroups = new Map<string, { mib: number; rows: Row[] }>();
  let activeCount = 0;
  let totalMiB = 0;

  for (const r of rows) {
    const mem = r.memory;
    if (mem?.how === 'shared' && mem.group) {
      const g = sharedGroups.get(mem.group);
      if (g) {
        g.rows.push(r);
        if (mem.mib > g.mib) g.mib = mem.mib;
      } else {
        sharedGroups.set(mem.group, { mib: mem.mib, rows: [r] });
      }
      continue;
    }
    if (mem?.how === 'measured') {
      activeCount += 1;
      totalMiB += mem.mib;
      items.push({
        key: r.key,
        kind: 'measured',
        harness: r.harness,
        name: r.name,
        memText: formatMiB(mem.mib),
        mib: mem.mib,
        row: r,
      });
      continue;
    }
    if (mem?.how === 'estimate') {
      activeCount += 1;
      totalMiB += mem.mib;
      items.push({
        key: r.key,
        kind: 'estimate',
        harness: r.harness,
        name: r.name,
        memText: `约 ${formatMiB(mem.mib)}`,
        mib: mem.mib,
        row: r,
      });
      continue;
    }
    const shut = isClosed(r);
    if (shut || (r.harness === 'dsh' && (r.asleep || r.state !== 'working'))) {
      items.push({
        key: r.key,
        kind: 'asleep',
        harness: r.harness,
        name: r.name,
        memText: shut ? '没开着，不占' : '睡着，不占',
        mib: -1,
        row: r,
      });
      continue;
    }
    items.push({
      key: r.key,
      kind: 'unknown',
      harness: r.harness,
      name: r.name,
      memText: '未测',
      mib: -2,
      row: r,
    });
  }

  for (const [group, { mib, rows: members }] of sharedGroups) {
    const sorted = [...members].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    const lead = sorted[0]!;
    totalMiB += mib;
    activeCount += sorted.length;
    if (sorted.length === 1) {
      items.push({
        key: lead.key,
        kind: 'measured',
        harness: lead.harness,
        name: lead.name,
        memText: formatMiB(mib),
        mib,
        row: lead,
      });
    } else {
      items.push({
        key: `shared:${group}`,
        kind: 'shared',
        harness: lead.harness,
        name: `${sorted.length} 个会话共用`,
        memText: formatMiB(mib),
        mib,
        row: lead,
        groupRows: sorted,
      });
    }
  }

  items.sort((a, b) => b.mib - a.mib || (b.row.at ?? 0) - (a.row.at ?? 0) || a.name.localeCompare(b.name, 'zh'));
  return { items, activeCount, totalMiB };
}

/** 构造所有机器卡片，快满/告警的排最前，失联的排最后。 */
export function buildMachineCards(
  lists: readonly NodeList[],
  rows: readonly Row[],
  storedMachines: readonly MachineStat[] = [],
  historyMap: Readonly<Record<string, readonly MachineHistoryPoint[]>> = {},
  now = Date.now(),
): MachineCardModel[] {
  const byId = new Map<string, MachineStat>();
  const ingest = (stat: MachineStat) => {
    const prev = byId.get(stat.id);
    byId.set(stat.id, prev ? mergeStats(prev, stat) : stat);
  };
  for (const s of storedMachines) ingest(s);
  for (const l of lists) for (const s of l.machine_stats ?? []) ingest(s);

  const places = placesOf(lists);
  const nodeByMachine = new Map<string, NodeList>();
  for (const l of lists) {
    if (l.machine?.id && !nodeByMachine.has(l.machine.id)) nodeByMachine.set(l.machine.id, l);
  }
  const rowsByMachine = new Map<string, Row[]>();
  const nodeMachineId = new Map<string, string>();
  for (const l of lists) if (l.machine?.id) nodeMachineId.set(l.node.id, l.machine.id);
  for (const r of rows) {
    const mid = r.machine?.id ?? nodeMachineId.get(r.node);
    if (!mid) continue;
    const arr = rowsByMachine.get(mid) ?? [];
    arr.push(r);
    rowsByMachine.set(mid, arr);
  }

  const cards: MachineCardModel[] = [];
  for (const stat of byId.values()) {
    const nodeList = nodeByMachine.get(stat.id);
    const marketName = nodeList?.node.name?.trim();
    const desk = deskPlace(lists, { id: stat.id, name: stat.name });
    const place = nodeList ? places.get(nodeList.node.id) : undefined;
    const namedPlace = place?.where && !/^\.?\d+(?:[:.]\d+)*$/.test(place.where) ? place.where : undefined;
    const displayName = marketName || namedPlace || nodeList?.machine?.name?.trim() || desk?.where || stat.name || place?.where || stat.id;
    const titleParts = [...new Set([displayName, stat.name, nodeList?.node.address].filter(Boolean))];
    const fullTitle = titleParts.join(' · ');

    const stale = now - stat.at > MACHINE_STALE_MS;
    const sampledClock = formatClock(stat.at);
    const staleText = stale ? `${sampledClock} 以后没报` : undefined;

    const memPct = !stale && stat.memory ? clampPct((stat.memory.usedMiB / stat.memory.totalMiB) * 100) : null;
    const dshHosts = stale ? [] : (stat.hosts ?? []).map(dshHostView).sort((a, b) => b.pct - a.pct || b.usedMiB - a.usedMiB);
    const primaryDsh = dshHosts[0];
    const anyOverWake = dshHosts.some((h) => h.overWake);
    const anyDshDanger = dshHosts.some((h) => h.tone === 'danger');

    let tone: MachineTone = 'ok';
    let statusLabel = '正常';
    if (stale) {
      tone = 'stale';
      statusLabel = staleText!;
    } else if ((memPct !== null && memPct >= 90) || anyDshDanger) {
      tone = 'danger';
      statusLabel = memPct !== null && memPct >= 90 ? '内存过九成' : 'DSH 达九成';
    } else if ((memPct !== null && memPct >= 80) || anyOverWake) {
      tone = 'warn';
      statusLabel = anyOverWake ? '过唤醒线' : '内存过八成';
    }

    // FIRST-203 #2：「现在叫不醒别的会话」只留在总览行
    let overviewNote: string;
    if (stale) {
      overviewNote = staleText!;
    } else if (anyOverWake) {
      overviewNote = '现在叫不醒别的会话';
    } else if (memPct !== null && memPct >= 90) {
      overviewNote = `整机内存 ${Math.round(memPct)}%`;
    } else if (memPct !== null && memPct >= 80) {
      overviewNote = `整机内存 ${Math.round(memPct)}%`;
    } else if (stat.cpu && stat.memory) {
      overviewNote = `CPU ${Math.round(stat.cpu.pct)}% · 内存 ${Math.round(memPct ?? 0)}%`;
    } else if (stat.memory) {
      overviewNote = `内存 ${Math.round(memPct ?? 0)}%`;
    } else if (primaryDsh) {
      overviewNote = `DSH 正常 · ${formatGiBNumber(primaryDsh.usedMiB)} / ${formatGiBNumber(primaryDsh.limitMiB)} GB`;
    } else {
      overviewNote = '已上报';
    }

    let overviewMeter: MachineCardModel['overviewMeter'] = null;
    if (!stale) {
      if (primaryDsh && (anyOverWake || anyDshDanger || !stat.memory)) {
        overviewMeter = {
          text: `${formatGiBNumber(primaryDsh.usedMiB)}/${formatGiBNumber(primaryDsh.limitMiB)}G`,
          pct: primaryDsh.pct,
          wakePct: primaryDsh.wakePct,
          tone: primaryDsh.tone,
        };
      } else if (stat.memory && memPct !== null) {
        overviewMeter = {
          text: `${formatGiBNumber(stat.memory.usedMiB)}/${formatGiBNumber(stat.memory.totalMiB)}G`,
          pct: memPct,
          tone: memPct >= 90 ? 'danger' : memPct >= 80 ? 'warn' : 'ok',
        };
      }
    }

    // 合并历史点与当前最新点（避免刚采完还没拉 /machines 时缺最后一个点）
    const rawHistory = [...(historyMap[stat.id] ?? [])];
    if (!stale && (rawHistory.length === 0 || rawHistory[rawHistory.length - 1]!.at < stat.at)) {
      rawHistory.push({
        at: stat.at,
        ...(stat.cpu ? { cpu_pct: stat.cpu.pct } : {}),
        ...(stat.memory ? { mem_used_mib: stat.memory.usedMiB, mem_total_mib: stat.memory.totalMiB } : {}),
        ...(primaryDsh ? { dsh_used_mib: primaryDsh.usedMiB, dsh_limit_mib: primaryDsh.limitMiB, dsh_wake_mib: primaryDsh.wakeLineMiB } : {}),
      });
    }

    const { items: sessions, activeCount, totalMiB } = stale
      ? { items: [], activeCount: 0, totalMiB: 0 }
      : buildMachineSessions(rowsByMachine.get(stat.id) ?? []);

    const fillScore = stale ? -1 : Math.max(memPct ?? 0, primaryDsh?.pct ?? 0);

    cards.push({
      id: stat.id,
      displayName,
      fullTitle,
      system: stat.system,
      at: stat.at,
      sampledClock,
      stale,
      staleText,
      tone,
      statusLabel,
      overviewNote,
      overviewMeter,
      ...(!stale && stat.cpu ? { cpu: stat.cpu } : {}),
      ...(!stale && stat.memory && memPct !== null ? { memory: { ...stat.memory, pct: memPct } } : {}),
      dshHosts,
      primaryDsh,
      history: rawHistory,
      sessions,
      activeSessionCount: activeCount,
      sessionTotalMiB: totalMiB,
      fillScore,
    });
  }

  const rank: Record<MachineTone, number> = { danger: 0, warn: 1, ok: 2, stale: 3 };
  cards.sort((a, b) => rank[a.tone] - rank[b.tone] || b.fillScore - a.fillScore || a.displayName.localeCompare(b.displayName, 'zh'));
  return cards;
}

/** 顶栏「机器」按钮红/橙数字：为 0 不显示。 */
export function machineBadgeCounts(cards: readonly MachineCardModel[]): { red: number; orange: number } {
  let red = 0;
  let orange = 0;
  for (const c of cards) {
    if (c.tone === 'danger') red += 1;
    else if (c.tone === 'warn') orange += 1;
  }
  return { red, orange };
}
