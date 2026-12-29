import { useMemo, useState, type MouseEvent } from 'react';
import { Button } from 'antd';
import { CloseOutlined, DesktopOutlined, DownOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons';
import { HarnessLabel } from '../../components/SessionOrigin';
import {
  formatClock,
  formatGiBNumber,
  formatMiB,
  machineBadgeCounts,
  type MachineCardModel,
  type MachineDshView,
  type MachineHistoryPoint,
  type MachineSessionItem,
} from '../../machine-panel-view';
import type { Row } from '../../sessions-view';

function MeterBar({ pct, tone, wakePct }: { pct: number; tone: 'danger' | 'warn' | 'ok'; wakePct?: number }) {
  const safePct = Math.max(0, Math.min(100, pct));
  const safeWake = wakePct !== undefined ? Math.max(0, Math.min(100, wakePct)) : undefined;
  return (
    <svg className="wm-mp-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      <rect className="wm-mp-bar-bg" x="0" y="0" width="100" height="6" rx="3" />
      <rect className="wm-mp-bar-fill" data-tone={tone} x="0" y="0" width={safePct} height="6" rx="3" />
      {safeWake !== undefined && <line className="wm-mp-bar-tick" x1={safeWake} y1="0" x2={safeWake} y2="6" />}
    </svg>
  );
}

function TrendChart({ history }: { history: readonly MachineHistoryPoint[] }) {
  const [pickedIndex, setPickedIndex] = useState<number | null>(null);
  const points = useMemo(() => {
    if (!history.length) return [];
    const sorted = [...history].sort((a, b) => a.at - b.at);
    const minAt = sorted[0]!.at;
    const maxAt = sorted[sorted.length - 1]!.at;
    const span = Math.max(1, maxAt - minAt);
    return sorted.map((p, idx) => {
      const x = sorted.length === 1 ? 100 : 4 + ((p.at - minAt) / span) * 192;
      const memPct = p.mem_used_mib !== undefined && p.mem_total_mib && p.mem_total_mib > 0
        ? Math.max(0, Math.min(100, (p.mem_used_mib / p.mem_total_mib) * 100))
        : undefined;
      const cpuPct = p.cpu_pct !== undefined ? Math.max(0, Math.min(100, p.cpu_pct)) : undefined;
      const yMem = memPct !== undefined ? 30 - (memPct / 100) * 26 : undefined;
      const yCpu = cpuPct !== undefined ? 30 - (cpuPct / 100) * 26 : undefined;
      return { idx, x, yMem, yCpu, memPct, cpuPct, raw: p };
    });
  }, [history]);

  if (!points.length) {
    return (
      <div className="wm-mp-trend" data-testid="machine-trend">
        <div className="wm-mp-trend-head">
          <span>近 24 小时</span>
          <span className="wm-mp-muted">暂无采样</span>
        </div>
      </div>
    );
  }

  const activeIdx = pickedIndex !== null && pickedIndex < points.length ? pickedIndex : points.length - 1;
  const active = points[activeIdx]!;
  const memLine = points.filter((p) => p.yMem !== undefined).map((p) => `${p.x.toFixed(1)},${p.yMem!.toFixed(1)}`).join(' ');
  const cpuLine = points.filter((p) => p.yCpu !== undefined).map((p) => `${p.x.toFixed(1)},${p.yCpu!.toFixed(1)}`).join(' ');

  const onSvgClick = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const xSvg = ((e.clientX - rect.left) / rect.width) * 200;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const dist = Math.abs(points[i]!.x - xSvg);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setPickedIndex(best);
  };

  const parts: string[] = [formatClock(active.raw.at)];
  if (active.raw.cpu_pct !== undefined) parts.push(`CPU ${Math.round(active.raw.cpu_pct)}%`);
  if (active.raw.mem_used_mib !== undefined && active.raw.mem_total_mib) {
    parts.push(`内存 ${formatGiBNumber(active.raw.mem_used_mib)}/${formatGiBNumber(active.raw.mem_total_mib)}G`);
  } else if (active.raw.dsh_used_mib !== undefined && active.raw.dsh_limit_mib) {
    parts.push(`DSH ${formatGiBNumber(active.raw.dsh_used_mib)}/${formatGiBNumber(active.raw.dsh_limit_mib)}G`);
  }

  return (
    <div className="wm-mp-trend" data-testid="machine-trend">
      <div className="wm-mp-trend-head">
        <span>近 24 小时</span>
        <span className="wm-mp-trend-readout" data-testid="machine-trend-readout">{parts.join(' · ')}</span>
      </div>
      <div className="wm-mp-trend-canvas">
        <svg
          className="wm-mp-trend-svg"
          viewBox="0 0 200 34"
          preserveAspectRatio="none"
          role="img"
          aria-label="近 24 小时 CPU 与内存细线，点击可查看对应时间点"
          onClick={onSvgClick}
        >
          <line className="wm-mp-trend-grid" x1="4" y1="17" x2="196" y2="17" />
          <line className="wm-mp-trend-grid" x1="4" y1="30" x2="196" y2="30" />
          {memLine && <polyline className="wm-mp-line-mem" points={memLine} />}
          {cpuLine && <polyline className="wm-mp-line-cpu" points={cpuLine} />}
          <line className="wm-mp-trend-cursor" x1={active.x} y1="2" x2={active.x} y2="32" />
          {active.yMem !== undefined && <circle className="wm-mp-dot-mem" cx={active.x} cy={active.yMem} r="2.6" />}
          {active.yCpu !== undefined && <circle className="wm-mp-dot-cpu" cx={active.x} cy={active.yCpu} r="2.2" />}
        </svg>
        <div className="wm-mp-trend-legend" aria-hidden="true">
          <span><i className="wm-mp-swatch-mem" />内存</span>
          <span><i className="wm-mp-swatch-cpu" />CPU</span>
        </div>
      </div>
    </div>
  );
}

function DshBlock({ host, multi }: { host: MachineDshView; multi: boolean }) {
  const shortHome = multi ? host.home.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? host.home : '';
  return (
    <div className="wm-mp-metric wm-mp-dsh" data-testid="machine-dsh-metric">
      <div className="wm-mp-metric-row">
        <span className="wm-mp-metric-label" title={multi ? host.home : undefined}>
          DSH 服务内存{shortHome ? `（${shortHome}）` : ''}
        </span>
        <strong className="wm-mp-metric-val wm-mono" data-tone={host.tone}>
          {formatGiBNumber(host.usedMiB)} / {formatGiBNumber(host.limitMiB)} GB
        </strong>
      </div>
      <MeterBar pct={host.pct} tone={host.tone} wakePct={host.wakePct} />
      <div className="wm-mp-metric-sub">
        <span>{host.wakeNote}</span>
        <span className="wm-mono">常驻 {formatMiB(host.rssMiB)}</span>
      </div>
    </div>
  );
}

function SessionItemRow({
  item,
  picked,
  onPick,
}: {
  item: MachineSessionItem;
  picked?: string;
  onPick: (row: Row) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  if (item.kind === 'shared' && item.groupRows?.length) {
    const anyPicked = item.groupRows.some((r) => r.key === picked);
    return (
      <li className="wm-mp-s-group" data-testid="machine-session-shared">
        <button
          type="button"
          className="wm-mp-s-btn"
          aria-expanded={expanded}
          aria-current={anyPicked || undefined}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="wm-mp-s-left">
            {expanded ? <DownOutlined /> : <RightOutlined />}
            <HarnessLabel source={item.harness} />
            <span className="wm-mp-s-name">{item.name}</span>
          </span>
          <span className="wm-mp-s-mem wm-mono">{item.memText}</span>
        </button>
        {expanded && (
          <ul className="wm-mp-s-sub">
            {item.groupRows.map((member) => (
              <li key={member.key}>
                <button
                  type="button"
                  className="wm-mp-s-sub-btn"
                  aria-current={member.key === picked || undefined}
                  onClick={() => onPick(member)}
                >
                  <span className="wm-mp-s-name" title={member.name}>{member.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <li data-testid="machine-session-row" data-kind={item.kind}>
      <button
        type="button"
        className="wm-mp-s-btn"
        aria-current={item.row.key === picked || undefined}
        onClick={() => onPick(item.row)}
      >
        <span className="wm-mp-s-left">
          <HarnessLabel source={item.harness} />
          <span className="wm-mp-s-name" title={item.name}>{item.name}</span>
        </span>
        <span className="wm-mp-s-mem wm-mono" data-asleep={item.kind === 'asleep' || undefined}>
          {item.memText}
        </span>
      </button>
    </li>
  );
}

/** 顶栏「机器」按钮：有红/橙告警才显示对应数字，为 0 不显示。 */
export function MachinePanelButton({
  cards,
  open,
  onToggle,
}: {
  cards: readonly MachineCardModel[];
  open: boolean;
  onToggle: () => void;
}) {
  const { red, orange } = useMemo(() => machineBadgeCounts(cards), [cards]);
  return (
    <Button
      icon={<DesktopOutlined />}
      type={open ? 'primary' : 'default'}
      ghost={open}
      aria-pressed={open}
      onClick={onToggle}
      className="wm-mp-toggle"
      data-testid="sessions-machines-toggle"
    >
      <span>机器</span>
      {red > 0 && <span className="wm-mp-pill" data-tone="danger" data-testid="machines-badge-red">{red}</span>}
      {orange > 0 && <span className="wm-mp-pill" data-tone="warn" data-testid="machines-badge-orange">{orange}</span>}
    </Button>
  );
}

/** 会话页右侧停靠「机器」面板（方案 B：总览条 + 单台详情）。 */
export default function MachinePanel({
  cards,
  pickedSessionKey,
  loading,
  onPickSession,
  onRefresh,
  onClose,
}: {
  cards: readonly MachineCardModel[];
  pickedSessionKey?: string;
  loading?: boolean;
  onPickSession: (row: Row) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string>('');
  const [showAllSessions, setShowAllSessions] = useState(false);

  const selected = useMemo(
    () => cards.find((c) => c.id === selectedId) ?? cards[0],
    [cards, selectedId],
  );

  const selectMachine = (id: string) => {
    setSelectedId(id);
    setShowAllSessions(false);
  };

  const visibleSessions = selected
    ? (showAllSessions ? selected.sessions : selected.sessions.slice(0, 5))
    : [];
  const hiddenCount = selected ? Math.max(0, selected.sessions.length - visibleSessions.length) : 0;

  return (
    <aside className="wm-box wm-mp" aria-label="机器状况" data-testid="machine-panel">
      <header className="wm-mp-head">
        <h2>
          机器
          {cards.length > 0 && <span className="wm-sec-n">{cards.length}</span>}
        </h2>
        <div className="wm-mp-head-acts">
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={onRefresh}
            aria-label="刷新机器状况"
            data-testid="machine-panel-refresh"
          >
            刷新
          </Button>
          <Button
            size="small"
            icon={<CloseOutlined />}
            onClick={onClose}
            aria-label="关闭机器面板"
            data-testid="machine-panel-close"
          >
            关闭
          </Button>
        </div>
      </header>

      {!cards.length ? (
        <div className="wm-mp-empty" data-testid="machine-panel-empty">
          <p>还没有收到机器负载信息。</p>
          <p className="wm-mp-muted">节点升级到 0.8.44 并上报后，这里会显示各台机器的 CPU、内存与 DSH 服务内存。</p>
        </div>
      ) : (
        <>
          <nav className="wm-mp-overview" aria-label="机器总览" data-testid="machine-overview">
            <ul>
              {cards.map((card) => {
                const active = card.id === selected?.id;
                return (
                  <li key={card.id}>
                    <button
                      type="button"
                      className="wm-mp-ov-row"
                      data-tone={card.tone}
                      aria-pressed={active}
                      title={card.fullTitle}
                      data-testid="machine-overview-row"
                      data-machine-id={card.id}
                      onClick={() => selectMachine(card.id)}
                    >
                      <span className="wm-mp-dot" data-tone={card.tone} aria-hidden="true" />
                      <span className="wm-mp-ov-main">
                        <strong className="wm-mp-ov-name">{card.displayName}</strong>
                        <span className="wm-mp-ov-note" data-tone={card.tone}>{card.overviewNote}</span>
                      </span>
                      {card.overviewMeter ? (
                        <span className="wm-mp-ov-right">
                          <span className="wm-mp-ov-num wm-mono">{card.overviewMeter.text}</span>
                          <MeterBar
                            pct={card.overviewMeter.pct}
                            tone={card.overviewMeter.tone}
                            wakePct={card.overviewMeter.wakePct}
                          />
                        </span>
                      ) : (
                        <span className="wm-mp-ov-stale">{card.statusLabel}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          {selected && (
            <div className="wm-mp-detail" data-testid="machine-detail" data-machine-id={selected.id}>
              <div className="wm-mp-detail-head">
                <strong className="wm-mp-detail-name" title={selected.fullTitle}>{selected.displayName}</strong>
                <span className="wm-mp-detail-time">
                  {selected.stale ? selected.staleText : `${selected.sampledClock} 上报`}
                </span>
              </div>

              {selected.stale ? (
                <p className="wm-mp-stale-box" role="status" data-testid="machine-stale-notice">
                  {selected.staleText}，超过 40 分钟未收到新采样，不显示当前占用。
                </p>
              ) : (
                <div className="wm-mp-metrics">
                  {(selected.cpu || selected.memory) && (
                    <div className="wm-mp-metrics-grid">
                      {selected.cpu && (
                        <div className="wm-mp-metric" data-testid="machine-cpu-metric">
                          <div className="wm-mp-metric-row">
                            <span className="wm-mp-metric-label">CPU</span>
                            <strong className="wm-mp-metric-val wm-mono">{Math.round(selected.cpu.pct)}%</strong>
                          </div>
                          <MeterBar
                            pct={selected.cpu.pct}
                            tone={selected.cpu.pct >= 90 ? 'danger' : selected.cpu.pct >= 80 ? 'warn' : 'ok'}
                          />
                          <div className="wm-mp-metric-sub">
                            <span>{selected.cpu.cores} 核 · 近 {selected.cpu.minutes} 分钟</span>
                          </div>
                        </div>
                      )}
                      {selected.memory && (
                        <div className="wm-mp-metric" data-testid="machine-mem-metric">
                          <div className="wm-mp-metric-row">
                            <span className="wm-mp-metric-label">整机内存</span>
                            <strong
                              className="wm-mp-metric-val wm-mono"
                              data-tone={selected.memory.pct >= 90 ? 'danger' : selected.memory.pct >= 80 ? 'warn' : 'ok'}
                            >
                              {formatGiBNumber(selected.memory.usedMiB)} / {formatGiBNumber(selected.memory.totalMiB)} GB
                            </strong>
                          </div>
                          <MeterBar
                            pct={selected.memory.pct}
                            tone={selected.memory.pct >= 90 ? 'danger' : selected.memory.pct >= 80 ? 'warn' : 'ok'}
                          />
                          <div className="wm-mp-metric-sub">
                            <span>已用 {Math.round(selected.memory.pct)}%</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {selected.dshHosts.map((host) => (
                    <DshBlock key={host.home} host={host} multi={selected.dshHosts.length > 1} />
                  ))}
                </div>
              )}

              <TrendChart key={selected.id} history={selected.history} />

              <section className="wm-mp-sessions" aria-label="这台机器上的会话" data-testid="machine-sessions">
                <div className="wm-mp-sessions-head">
                  <h3>
                    这台上的会话
                    <span className="wm-sec-n">{selected.sessions.length}</span>
                  </h3>
                  {!selected.stale && selected.sessionTotalMiB > 0 && (
                    <span className="wm-mp-muted wm-mono">合计约 {formatMiB(selected.sessionTotalMiB)}</span>
                  )}
                </div>

                {selected.stale ? (
                  <p className="wm-mp-muted">失联期间不展示实时会话占用。</p>
                ) : !selected.sessions.length ? (
                  <p className="wm-mp-muted">这台机器上目前没有会话。</p>
                ) : (
                  <>
                    <ul className="wm-mp-s-list">
                      {visibleSessions.map((item) => (
                        <SessionItemRow
                          key={item.key}
                          item={item}
                          picked={pickedSessionKey}
                          onPick={onPickSession}
                        />
                      ))}
                    </ul>
                    {selected.sessions.length > 5 && (
                      <Button
                        size="small"
                        type="link"
                        className="wm-mp-more"
                        onClick={() => setShowAllSessions((v) => !v)}
                        data-testid="machine-sessions-more"
                      >
                        {showAllSessions ? '只看前 5 个' : `展开其余 ${hiddenCount} 个（共 ${selected.sessions.length} 个）`}
                      </Button>
                    )}
                  </>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
