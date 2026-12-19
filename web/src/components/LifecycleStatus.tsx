import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Button, Skeleton, Typography } from 'antd';
import { getLifecycle } from '../api';
import { LINES_DOWN } from '../home-view';
import { loginHref } from '../login-href';
import { historicalLifecycleSnapshot, lifecycleAttemptText, lifecycleSuccessTime, lifecycleRetryLabel, type LifecycleRead, type LifecycleResult, type LifecycleTime } from '../lifecycle-view';

export function useLifecycleData<T>(read: (get: LifecycleRead) => Promise<LifecycleResult<T>>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LifecycleResult<T> | null>(null);
  const [lastGood, setLastGood] = useState<{ value: T; time: LifecycleTime } | null>(null);
  const [loading, setLoading] = useState(true);
  const [attemptedAt, setAttemptedAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 12000);
    setLoading(true);
    void read((path) => getLifecycle(path, controller.signal)).then((next) => {
      if (!active) return;
      setResult(next);
      if (next.kind === 'ok') {
        setLastGood(next);
      } else if (next.kind === 'login' || next.kind === 'forbidden' || next.kind === 'not-installed') {
        setLastGood(null);
      }
    }).catch(() => {
      if (active) setResult({ kind: 'unknown' });
    }).finally(() => {
      window.clearTimeout(timer);
      if (active) { setLoading(false); setAttemptedAt(Date.now()); }
    });
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [read, attempt]);
  return { result, history: historicalLifecycleSnapshot(result, lastGood), loading, attemptedAt, retry: () => setAttempt((value) => value + 1) };
}

const WORDING = {
  'not-installed': '生命周期功能未接入，暂时无法展示公司的线。',
  unavailable: '生命周期数据暂不可用，登记或依赖尚未就绪。',
  unknown: '暂时无法确认生命周期状态，请稍后重试。',
  login: '请登录后查看',
  forbidden: '当前账号无权查看',
  'identity-down': LINES_DOWN,
  empty: '暂无符合条件的生命周期对象。',
  stale: '数据已过期，以下为上次成功结果',
};
/** #1088 过期但从没成功过（没有 last_ok、会话里也没成功读过）：不说「过期」「上次成功」，也不写时间 */
export const NEVER_SUCCEEDED = '数据源还没有成功同步过，暂无可展示的数据。';

export function LifecycleStatus({ result, loading, admin, retry, last, filter, label, attemptedAt, compact, extra }: {
  result: LifecycleResult<unknown> | null;
  loading: boolean;
  /** 最近一次读完的时刻（useLifecycleData 给），失败时显示「最后尝试 HH:MM」 */
  attemptedAt?: number;
  admin: boolean;
  retry: () => void;
  last?: { count: number; time: LifecycleTime };
  filter?: string;
  label: string;
  /** 真零（读到了、一条都没有）时收成一行，不占首屏（产品形态研究 S4）；别的状态要说明和重试，照旧用框 */
  compact?: boolean;
  /** compact 那一行末尾放的东西（全景放「刷新线路」） */
  extra?: ReactNode;
}) {
  const location = useLocation();
  const kind = result?.kind === 'ok' ? 'empty' : result?.kind;
  const failure = result && 'requestId' in result ? result : undefined;
  const retryAt = failure?.retryAt;
  // 等 Retry-After 时每秒刷新一次，按钮上倒数；到时停
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!retryAt) return;
    let timer: number;
    function check() {
      const at = Date.now();
      setTick(at);
      const remaining = (retryAt ?? 0) - at;
      if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 1000));
    }
    check();
    return () => window.clearTimeout(timer);
  }, [retryAt]);
  if (!result || !kind) return <Skeleton active paragraph={{ rows: 4 }} />;
  const historical = kind === 'stale' ? last : undefined;
  const timestamp = historical ? lifecycleSuccessTime(historical.time) : undefined;
  const current = Math.max(tick, Date.now());
  const retryDisabled = !!retryAt && current < retryAt;
  const attempted = kind === 'unavailable' || kind === 'unknown' || kind === 'stale' ? lifecycleAttemptText(attemptedAt) : null;
  if (compact && kind === 'empty') return <section className="wm-lines-line" data-testid="lifecycle-state" data-state={kind} aria-label={label} aria-busy={loading}>
    <Typography.Text strong>{label}　<span data-testid="lifecycle-kpi">0</span></Typography.Text>
    <span role="status">{WORDING.empty}</span>
    {filter && <span>筛选：{filter}</span>}
    {extra}
  </section>;
  return <section className="wm-home-box" data-testid="lifecycle-state" data-state={kind}
    data-history={kind === 'stale' ? (historical ? 'old' : 'never') : undefined}
    aria-label={label} aria-busy={loading}>
    <Typography.Text strong>{label}　<span data-testid="lifecycle-kpi">{kind === 'empty' ? 0 : '—'}</span></Typography.Text>
    <p role="status" data-testid={kind === 'identity-down' ? 'home-lines-down' : undefined}>
      {kind === 'stale' && !historical ? NEVER_SUCCEEDED : WORDING[kind]}
      {kind === 'stale' && historical ? (timestamp ? '（上次成功 ' + timestamp + '）' : '。') : null}
    </p>
    {historical && <p>上次成功数量：{historical.count}{historical.time.asOf ? ' · 数据时点 ' + historical.time.asOf : ''}</p>}
    {filter && <Typography.Paragraph type="secondary">筛选：{filter}</Typography.Paragraph>}
    {kind === 'not-installed' && admin && <p>联系维护方核扩展交付</p>}
    {kind === 'login' && <Button href={loginHref(null, location.pathname + location.search)}>登录</Button>}
    {(kind === 'unavailable' || kind === 'unknown' || kind === 'stale') && <Button onClick={retry} loading={loading} disabled={retryDisabled} data-testid="lifecycle-retry">
      {lifecycleRetryLabel(retryAt, current)}
    </Button>}
    {attempted && <p className="wm-caption" data-testid="lifecycle-attempted">{attempted}</p>}
    {admin && failure?.code && kind === 'unavailable' && <p className="wm-caption" data-testid="lifecycle-code">错误码：{failure.code}</p>}
    {failure?.requestId && <p className="wm-caption">请求编号：{failure.requestId}</p>}
  </section>;
}
