import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Input, Skeleton, Space } from 'antd';
import { useDialog, useShellHost } from '../../cordis-shell/ShellContext';
import { dialogHandlesOf } from '../../cordis-shell/dialog-components';
import type { SeatSessionStopParams } from './SeatSessionStopDialog';
import { AS_PROXY, byHand, readSeatSession, sendSeatAction, type SeatAction, type SeatTarget, type SessionEvent, type SessionPage } from '../../seat-session';
import { saidIn, wordsIn } from '../../sessions-view';

/** 一句话：谁说的、说了什么。宿主自己塞的提示照原文写 */
function Entry({ event }: { event: SessionEvent }) {
  const said = event.type === 'user/message' ? saidIn(event) ?? { who: '系统提示', text: wordsIn(event), origin: undefined } : { who: '席位', text: wordsIn(event), origin: undefined };
  return <li className="wm-seat-session-entry" data-testid="seat-session-entry"><strong title={said.origin}>{said.who}</strong><div>{said.text}</div></li>;
}

export default function SeatSessionDrawer({ target, name, onClose }: { target: SeatTarget; name: string; onClose: () => void }) {
  const { host, team, seat, seat_id } = target;
  const ownerId = useId();
  const shell = useShellHost();
  const { show: showStop } = useDialog<SeatSessionStopParams>('seat-session-stop');
  useLayoutEffect(() => () => {
    const dialog = dialogHandlesOf(shell).find(handle => handle.dialogId === 'seat-session-stop');
    const params = dialog?.getSnapshot().params as SeatSessionStopParams | null | undefined;
    if (params?.ownerId === ownerId) dialog?.close();
  }, [shell, ownerId, host, team, seat, seat_id]);
  const [cursors, setCursors] = useState<number[]>([]);
  const before = cursors.at(-1);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<SessionPage | null>(null);
  const [reading, setReading] = useState(true);
  const [writing, setWriting] = useState(false);
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [input, setInput] = useState('');
  const command = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => () => command.current?.abort(), []);
  useEffect(() => {
    // 拒绝后禁用发起操作的按钮，焦点仍留在抽屉内。
    if (notice && !notice.ok && !page) feedback.current?.focus();
  }, [notice, page]);
  useEffect(() => {
    const read = new AbortController();
    setReading(true); setPage(null); setReadError('');
    void readSeatSession({ host, team, seat, seat_id }, { before }, read.signal).then(result => {
      if (read.signal.aborted) return;
      setReading(false);
      if (result.ok) setPage(result.data);
      else setReadError(result.text);
    });
    return () => read.abort();
  }, [host, team, seat, seat_id, before, refresh]);
  const disabled = reading || writing || !page;
  const tooLong = [...input].length > 8000;
  const canSend = !disabled && input.trim() !== '' && !tooLong;

  async function submit(action: SeatAction) {
    if (disabled || command.current) return;
    const pending = new AbortController();
    command.current = pending;
    setWriting(true); setNotice(null);
    const result = await sendSeatAction(target, action.action === 'stop' ? action : { ...action, ...byHand(page?.voice) }, pending.signal);
    if (pending.signal.aborted) return;
    command.current = null;
    setWriting(false);
    setNotice({ ok: result.ok, text: result.ok ? result.data : result.text });
    if (result.ok && action.action !== 'stop') setInput('');
    if (!result.ok && result.unavailable) setPage(null);
    if (!result.ok && result.unheard) setPage((p) => p && { ...p, voice: false });
  }

  function move(next: number[]) {
    setReading(true); setPage(null); setNotice(null); setCursors(next);
  }

  return (
    <Drawer open title={name + ' · 席位会话'} onClose={onClose} width="min(100vw, 600px)">
      <Space direction="vertical" size="middle" className="wm-seat-session" data-testid="seat-session-panel">
        <Space wrap>
          <Button size="small" disabled={reading || writing || page?.next === undefined} onClick={() => page?.next !== undefined && move([...cursors, page.next])}>更早</Button>
          <Button size="small" disabled={reading || writing || !cursors.length} onClick={() => move(cursors.slice(0, -1))}>较新一页</Button>
          <Button size="small" disabled={reading || writing} onClick={() => { move([]); setRefresh(n => n + 1); }}>刷新最新</Button>
          {page && <span data-testid="seat-session-range">{page.events.length ? (cursors.length ? '更早的 ' : '最近 ') + page.events.length + ' 句' : page.next === undefined ? '暂无会话内容' : '这一段没有人说话，点「更早」接着看'}</span>}
        </Space>
        {readError && <Alert showIcon type="warning" message={readError} data-testid="seat-session-read-error" />}
        {reading && <Skeleton active paragraph={{ rows: 2 }} />}
        {page && page.events.length > 0 && <ol className="wm-seat-session-entries" aria-label="会话内容">
          {page.events.map(event => <Entry key={event.seq} event={event} />)}
        </ol>}
        <Input.TextArea aria-label="发给席位的内容" placeholder="输入要发给席位的内容" value={input} disabled={disabled}
          onChange={event => setInput(event.target.value)} autoSize={{ minRows: 2, maxRows: 6 }} status={tooLong ? 'error' : undefined} />
        {tooLong && <Alert type="warning" message="一次最多发送 8000 字。" />}
        {page?.voice === false && <span className="wm-ss-quiet" data-testid="seat-session-proxy">{AS_PROXY}</span>}
        <Space wrap>
          <Button type="primary" disabled={!canSend} onClick={() => void submit({ action: 'steer', text: input })}>发给当前轮</Button>
          <Button disabled={!canSend} onClick={() => void submit({ action: 'queue', text: input })}>加入队列</Button>
          <Button danger disabled={disabled} data-testid="seat-session-stop-open"
            onClick={() => showStop({ ownerId, stop: () => submit({ action: 'stop' }) })}>停止当前轮</Button>
        </Space>
        {writing && <span role="status">正在提交操作…</span>}
        {notice && <div ref={feedback} tabIndex={-1}><Alert showIcon type={notice.ok ? 'success' : 'warning'} message={notice.text} data-testid="seat-session-action-result" /></div>}
      </Space>
    </Drawer>
  );
}
