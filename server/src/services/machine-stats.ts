/**
 * 各台机器的 CPU、内存与 DSH 宿主水位（A2A-NET 0.8.44+，随 GET /__dsh_a2a/user/sessions 捎带）。
 *
 * 市场侧按 (machine_id, sampled_at) 落库保留 7 天、过期清扫；对外返回每台最新快照与近 24 小时走势，
 * 只给市场属主本人看（由 NodeSessionService.permit 判权）。不存路径、命令行、环境变量等私密信息。
 * SQL 只用 SQLite 与 PostgreSQL 两库通用写法（不写 datetime('now')、不写 INSERT OR REPLACE）。
 */
import { db } from '../db.ts';
import { object, type JsonObject } from './node-delegate.ts';

export const MACHINE_STATS_KEEP_MS = 7 * 86_400_000;
export const MACHINE_STATS_HISTORY_MS = 24 * 3_600_000;
const MAX_MACHINES = 64;
const MAX_HOSTS_PER_MACHINE = 16;
const SYSTEMS = new Set(['windows', 'mac', 'linux', 'wsl'] as const);
const MEMORY_HOW = new Set(['measured', 'shared', 'estimate'] as const);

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

const cleanText = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return undefined;
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join('') : s;
};
const nonNegInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000_000 ? Math.round(v) : undefined;
const posInt = (v: unknown): number | undefined => {
  const n = nonNegInt(v);
  return n !== undefined && n > 0 ? n : undefined;
};
const pctNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v * 10) / 10 : undefined;
const epochMs = (v: unknown): number | undefined => {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= 8_640_000_000_000_000 ? Math.trunc(ms) : undefined;
};

/** 清洗单条会话的 memory 字段；非法或缺失返回 undefined。 */
export function sessionMemoryOf(raw: unknown): SessionMemory | undefined {
  if (!object(raw)) return undefined;
  const mib = nonNegInt(raw.mib);
  if (mib === undefined || typeof raw.how !== 'string' || !MEMORY_HOW.has(raw.how as SessionMemoryHow)) return undefined;
  const how = raw.how as SessionMemoryHow;
  if (how === 'shared') {
    const group = cleanText(raw.group, 120);
    if (!group) return undefined;
    return { mib, how, group };
  }
  return { mib, how };
}

function hostStatOf(raw: unknown): MachineHostStat | undefined {
  if (!object(raw)) return undefined;
  const home = cleanText(raw.home, 64);
  const rssMiB = nonNegInt(raw.rssMiB);
  const heapUsedMiB = nonNegInt(raw.heapUsedMiB);
  const heapLimitMiB = posInt(raw.heapLimitMiB);
  const wakeLineMiB = posInt(raw.wakeLineMiB);
  if (!home || rssMiB === undefined || heapUsedMiB === undefined || heapLimitMiB === undefined || wakeLineMiB === undefined) return undefined;
  return { home, rssMiB, heapUsedMiB, heapLimitMiB, wakeLineMiB };
}

function machineStatOf(raw: unknown): MachineStat | undefined {
  if (!object(raw)) return undefined;
  const id = cleanText(raw.id, 120);
  const name = cleanText(raw.name, 200);
  const at = epochMs(raw.at);
  if (!id || !name || at === undefined) return undefined;
  const system: MachineSystem = typeof raw.system === 'string' && SYSTEMS.has(raw.system as MachineSystem)
    ? (raw.system as MachineSystem)
    : 'linux';
  const wsl = system === 'wsl';
  let cpu: MachineCpuStat | undefined;
  if (!wsl && object(raw.cpu)) {
    const pct = pctNum(raw.cpu.pct);
    const cores = posInt(raw.cpu.cores);
    const minutes = posInt(raw.cpu.minutes);
    if (pct !== undefined && cores !== undefined && minutes !== undefined) cpu = { pct, cores, minutes };
  }
  let memory: MachineMemoryStat | undefined;
  if (!wsl && object(raw.memory)) {
    const usedMiB = nonNegInt(raw.memory.usedMiB);
    const totalMiB = posInt(raw.memory.totalMiB);
    if (usedMiB !== undefined && totalMiB !== undefined && usedMiB <= totalMiB * 2) memory = { usedMiB, totalMiB };
  }
  const hostsMap = new Map<string, MachineHostStat>();
  if (Array.isArray(raw.hosts)) {
    for (const item of raw.hosts.slice(0, MAX_HOSTS_PER_MACHINE)) {
      const h = hostStatOf(item);
      if (h) hostsMap.set(h.home, h);
    }
  }
  const hosts = [...hostsMap.values()];
  return {
    id,
    name,
    system,
    at,
    ...(cpu ? { cpu } : {}),
    ...(memory ? { memory } : {}),
    ...(hosts.length ? { hosts } : {}),
  };
}

/** 合并同 machine.id 的两条快照：外层系统优先于 wsl，cpu/memory 取较新的非 wsl，hosts 按 home 并集取较新。 */
export function mergeMachineStat(a: MachineStat, b: MachineStat): MachineStat {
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
  const hostList = [...hosts.values()].slice(0, MAX_HOSTS_PER_MACHINE);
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

/** 清洗并按 machine.id 合并节点返回的 machineStats 数组。 */
export function machineStatsOf(raw: unknown): MachineStat[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, MachineStat>();
  for (const item of raw.slice(0, MAX_MACHINES)) {
    const stat = machineStatOf(item);
    if (!stat) continue;
    const prev = merged.get(stat.id);
    merged.set(stat.id, prev ? mergeMachineStat(prev, stat) : stat);
  }
  return [...merged.values()];
}

interface SampleRow {
  machine_id: string;
  sampled_at: number;
  machine_name: string;
  system: string;
  cpu_pct: number | null;
  cpu_cores: number | null;
  cpu_minutes: number | null;
  mem_used_mib: number | null;
  mem_total_mib: number | null;
  hosts_json: string;
  recorded_at: number;
}

function rowToStat(row: SampleRow): MachineStat {
  let hosts: MachineHostStat[] = [];
  try {
    const parsed = JSON.parse(row.hosts_json || '[]');
    if (Array.isArray(parsed)) hosts = parsed.flatMap((h) => { const x = hostStatOf(h); return x ? [x] : []; });
  } catch { hosts = []; }
  const system: MachineSystem = SYSTEMS.has(row.system as MachineSystem) ? (row.system as MachineSystem) : 'linux';
  const cpu = row.cpu_pct !== null && row.cpu_cores !== null && row.cpu_minutes !== null
    ? { pct: row.cpu_pct, cores: row.cpu_cores, minutes: row.cpu_minutes }
    : undefined;
  const memory = row.mem_used_mib !== null && row.mem_total_mib !== null
    ? { usedMiB: row.mem_used_mib, totalMiB: row.mem_total_mib }
    : undefined;
  return {
    id: row.machine_id,
    name: row.machine_name || row.machine_id,
    system,
    at: row.sampled_at,
    ...(cpu ? { cpu } : {}),
    ...(memory ? { memory } : {}),
    ...(hosts.length ? { hosts } : {}),
  };
}

function primaryDshHost(hosts: readonly MachineHostStat[] | undefined): MachineHostStat | undefined {
  if (!hosts || hosts.length === 0) return undefined;
  return [...hosts].sort((a, b) => (b.heapUsedMiB / b.heapLimitMiB) - (a.heapUsedMiB / a.heapLimitMiB) || b.heapUsedMiB - a.heapUsedMiB)[0];
}

function statToHistoryPoint(stat: MachineStat): MachineHistoryPoint {
  const host = primaryDshHost(stat.hosts);
  return {
    at: stat.at,
    ...(stat.cpu ? { cpu_pct: stat.cpu.pct } : {}),
    ...(stat.memory ? { mem_used_mib: stat.memory.usedMiB, mem_total_mib: stat.memory.totalMiB } : {}),
    ...(host ? { dsh_used_mib: host.heapUsedMiB, dsh_limit_mib: host.heapLimitMiB, dsh_wake_mib: host.wakeLineMiB } : {}),
  };
}

/** 清理超过 7 天的采样点（按采样时刻与入库时刻同时兜底）。 */
export function purgeExpiredMachineStats(now = Date.now()): number {
  const cutoff = now - MACHINE_STATS_KEEP_MS;
  return Number(db.prepare('DELETE FROM machine_stats_samples WHERE sampled_at < ? OR recorded_at < ?').run(cutoff, cutoff).changes ?? 0);
}

/** 把本次收到的 machineStats 写入 7 天库（同 machine_id + sampled_at 合并更新），并清扫过期行。 */
export function recordMachineStats(entries: readonly MachineStat[], now = Date.now()): void {
  purgeExpiredMachineStats(now);
  if (entries.length === 0) return;
  const cutoff = now - MACHINE_STATS_KEEP_MS;
  const selectOne = db.prepare('SELECT machine_id, sampled_at, machine_name, system, cpu_pct, cpu_cores, cpu_minutes, mem_used_mib, mem_total_mib, hosts_json, recorded_at FROM machine_stats_samples WHERE machine_id = ? AND sampled_at = ?');
  const upsert = db.prepare(
    `INSERT INTO machine_stats_samples (machine_id, sampled_at, machine_name, system, cpu_pct, cpu_cores, cpu_minutes, mem_used_mib, mem_total_mib, hosts_json, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (machine_id, sampled_at) DO UPDATE SET
       machine_name = excluded.machine_name,
       system = excluded.system,
       cpu_pct = excluded.cpu_pct,
       cpu_cores = excluded.cpu_cores,
       cpu_minutes = excluded.cpu_minutes,
       mem_used_mib = excluded.mem_used_mib,
       mem_total_mib = excluded.mem_total_mib,
       hosts_json = excluded.hosts_json,
       recorded_at = excluded.recorded_at`
  );
  for (const item of entries) {
    if (item.at < cutoff) continue;
    const existing = selectOne.get(item.id, item.at) as unknown as SampleRow | undefined;
    const merged = existing ? mergeMachineStat(rowToStat(existing), item) : item;
    upsert.run(
      merged.id,
      merged.at,
      merged.name,
      merged.system,
      merged.cpu?.pct ?? null,
      merged.cpu?.cores ?? null,
      merged.cpu?.minutes ?? null,
      merged.memory?.usedMiB ?? null,
      merged.memory?.totalMiB ?? null,
      JSON.stringify(merged.hosts ?? []),
      now,
    );
  }
}

/** 读每台机器最近一条（7 天内）与近 24 小时走势点（升序）。 */
export function readMachineStatsHistory(now = Date.now()): { machines: JsonObject[]; history: Record<string, MachineHistoryPoint[]> } {
  purgeExpiredMachineStats(now);
  const since24h = now - MACHINE_STATS_HISTORY_MS;
  const rows = db.prepare(
    `SELECT machine_id, sampled_at, machine_name, system, cpu_pct, cpu_cores, cpu_minutes, mem_used_mib, mem_total_mib, hosts_json, recorded_at
     FROM machine_stats_samples
     ORDER BY machine_id ASC, sampled_at ASC`
  ).all() as unknown as SampleRow[];

  const latestByMachine = new Map<string, MachineStat>();
  const history: Record<string, MachineHistoryPoint[]> = {};

  for (const row of rows) {
    const stat = rowToStat(row);
    const prev = latestByMachine.get(stat.id);
    // 同一台机器较新的快照若仅来自 WSL（缺整机 cpu/memory），保留较近的外层整机信息仅当采样时刻相同；跨时刻以最新为准
    latestByMachine.set(stat.id, prev && prev.at === stat.at ? mergeMachineStat(prev, stat) : stat);
    if (stat.at >= since24h) {
      const list = history[stat.id] ?? (history[stat.id] = []);
      list.push(statToHistoryPoint(stat));
    }
  }

  return {
    machines: [...latestByMachine.values()] as unknown as JsonObject[],
    history,
  };
}
