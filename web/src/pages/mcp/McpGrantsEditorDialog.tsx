/** 改一个会话能用哪些工具（MCP 网关 → 改授权）。同一类工具一行，点一下换一挡（不给、只看、能改、全给），要细挑再展开；
 *  只给到某张台的，一张台一行，挡位一样。怎么分组、挡位怎么算在 grant-rows.ts；给不给得了、给到哪张台由服务端判。 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Checkbox, Modal, Typography } from 'antd';
import Parts from '../../components/Parts';
import PickFew from '../../components/PickFew';
import { useRecent } from '../../components/Recent';
import { adminActive, apiFetch } from '../../admin-token';
import { getAuthMe } from '../../api';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';
import {
  cardRow, cardsHeld, CATEGORY_TEXT, changeText, everyRow, flip, LEVEL_TEXT, levelOf, levelsOf, setLevel, strays, strayText, toolRows,
  type GrantCardRef, type GrantRow, type GrantTool, type Level,
} from '../../grant-rows';
import type { GrantViewItem } from '../../mcp-gateways-view';
import { doneWithUndo } from '../../undo-message';

export interface McpGrantsEditorParams {
  session: { id: number; name: string; grants: string[]; grants_view?: GrantViewItem[] };
  tools: GrantTool[];
  cards: GrantCardRef[];
  /** 没连上的上游：它们的工具这会儿列不出来 */
  down: string[];
  onChanged: () => void;
}

export default function McpGrantsEditorDialog({ state, dialog }: { state: DialogState<McpGrantsEditorParams>; dialog: RegisteredDialog<McpGrantsEditorParams> }) {
  if (!state.open || !state.params) return null;
  return <Editor key={state.params.session.id} {...state.params} onClose={dialog.close} />;
}

/** 一行：左边是哪一类、现在给了什么，右边一排挡位；「挑几个」展开成一样一个勾 */
function Row({ row, held, open = false, onLevel, onOpen, onFlip }: {
  row: GrantRow; held: ReadonlySet<string>; open?: boolean; onLevel: (level: Exclude<Level, 'some'>) => void; onOpen?: () => void; onFlip?: (token: string) => void;
}) {
  const level = levelOf(row, held), given = row.items.filter((x) => held.has(x.token)), levels = levelsOf(row).filter((l) => onOpen || (l !== 'some' && l !== 'all'));
  return (
    <div className="wm-gr-row" role="group" aria-label={row.title} data-testid="grant-row" data-row={row.key} data-level={level}>
      <div className="wm-gr-what">
        <Typography.Text strong>{row.title}</Typography.Text>
        <Typography.Text type="secondary" className="wm-caption" data-testid="grant-says">{onOpen && given.length ? `给了：${given.map((x) => x.says).join('、')}` : row.note}</Typography.Text>
      </div>
      <Parts label={`${row.title}：给到哪一挡`} testId={`grant-${row.key}`} value={open ? 'some' : level}
        parts={levels.map((l) => ({ key: l, label: l === 'some' && level === 'some' ? `挑了 ${given.length} 个` : LEVEL_TEXT[l] }))}
        onChange={(l) => { if (l === 'some') onOpen?.(); else onLevel(l as Exclude<Level, 'some'>); }} />
      {open && <div className="wm-gr-list">
        {row.items.map((x) => (
          <Checkbox key={x.token} checked={held.has(x.token)} onChange={() => onFlip?.(x.token)} data-testid="grant-item" data-token={x.token}>
            {x.says} <Typography.Text type="secondary" className="wm-caption">{[CATEGORY_TEXT[x.category] ?? '没写是哪类', x.tool, x.hint].filter(Boolean).join(' · ')}</Typography.Text>
          </Checkbox>
        ))}
      </div>}
    </div>
  );
}

function Editor({ session, tools, cards, down, onChanged, onClose }: McpGrantsEditorParams & { onClose: () => void }) {
  const { message } = App.useApp();
  const [sel, setSel] = useState<string[]>(session.grants);
  const [open, setOpen] = useState<readonly string[]>([]);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [saving, setSaving] = useState(false);
  const recent = useRecent();
  /** 来改的是不是属主本人：有一组只有他给得出去。问清了再摆，免得摆上又多出一行 */
  const [owner, setOwner] = useState<boolean>();
  useEffect(() => { let live = true; void getAuthMe().then((m) => { if (live) setOwner(m?.roles?.some((r) => r.id === 'owner') === true); }); return () => { live = false; }; }, []);
  const rows = useMemo(() => toolRows(tools, owner === true), [tools, owner]);
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  // 打开时就单独给过的，和这次加上的，都一直摆着：换成「不给」也不从眼前消失，改主意了还能点回来
  const shown = [...new Set([...cardsHeld(session.grants, cards), ...cardsHeld(sel, cards), ...added])].flatMap((id) => byId.get(id) ?? []);
  const cardRows = shown.map((c) => cardRow(tools, c, [...session.grants, ...sel]));
  const held = new Set(sel), odd = strays(session.grants, [...rows, ...cardRows]), change = changeText(session.grants, sel);
  const put = async (grants: string[]): Promise<{ grants: string[]; dropped: string[]; kept_unavailable: string[] }> => {
    const r = await apiFetch(`/api/mcp/sessions/${session.id}/grants`, { method: 'PUT', body: JSON.stringify({ grants }) });
    const j = await r.json().catch(() => ({})) as { grants?: unknown; dropped?: unknown; kept_unavailable?: unknown; message?: unknown; error?: unknown };
    if (!r.ok) throw new Error(String(j.message ?? j.error ?? `HTTP ${r.status}`));
    const list = (v: unknown, other: string[]) => (Array.isArray(v) ? v.map(String) : other);
    return { grants: list(j.grants, grants), dropped: list(j.dropped, []), kept_unavailable: list(j.kept_unavailable, []) };
  };
  const save = async () => {
    if (!adminActive() || saving || !change) return;
    setSaving(true);
    try {
      const got = await put(sel);
      onClose();
      onChanged();
      doneWithUndo(message, `存好了，它现在能用 ${got.grants.length} 个工具`, async () => {
        // 已经剔除的（工具下线、台删了）服务端不再认，改回去时不带
        try { await put(session.grants.filter((t) => !got.dropped.includes(t))); void message.success('撤回了，和改之前一样'); } catch (e) { message.error(`没撤回成：${(e as Error).message}`); }
        onChanged();
      });
      // #379：已下线的旧授权被剔除、所属上游暂不可达的旧授权被保留——都要让管理员看见
      if (got.dropped.length) message.warning(`已剔除 ${got.dropped.length} 个已下线的工具：${got.dropped.join('、')}`, 8);
      if (got.kept_unavailable.length) message.info(`保留 ${got.kept_unavailable.length} 个暂不可达上游的授权，上游恢复后生效：${got.kept_unavailable.join('、')}`, 8);
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  const line = (row: GrantRow) => (
    <Row key={row.key} row={row} held={held} open={open.includes(row.key)}
      onLevel={(l) => { setSel((s) => setLevel(row, l, s)); setOpen((o) => o.filter((k) => k !== row.key)); }}
      onOpen={() => setOpen((o) => (o.includes(row.key) ? o.filter((k) => k !== row.key) : [...o, row.key]))}
      onFlip={(t) => setSel((s) => flip(s, t))} />
  );
  const every = everyRow(rows), left = cards.filter((c) => !shown.some((x) => x.id === c.id));
  return (
    <Modal open title={`授权编辑：${session.name}`} width={880} onCancel={saving ? undefined : onClose} maskClosable={false} data-testid="mcp-grants-editor" footer={[
      <Typography.Text key="change" type="secondary" className="wm-foot-say" aria-live="polite" data-testid="grant-diff">{change || '还没有改动'}</Typography.Text>,
      <Button key="cancel" disabled={saving} onClick={onClose}>取消</Button>,
      <Button key="ok" type="primary" loading={saving} disabled={!change} onClick={() => void save()} data-testid="grant-save">保存</Button>,
    ]}>
      <Typography.Paragraph type="secondary" className="wm-caption">点一下换一挡，保存以后马上照新的算。都不给，它就只能看自己的权限、找技能、申请工具。</Typography.Paragraph>
      {owner !== undefined && rows.length === 0 && <Alert type="warning" showIcon message="工具清单没读到，这会儿改不了" description="关掉这个窗口，刷新一下页面再打开。它现在能用的一个没动。" data-testid="grant-no-tools" />}
      {down.length > 0 && <Typography.Paragraph type="warning" className="wm-caption" data-testid="grant-down">上游 {down.join('、')} 没连上，它的工具这会儿列不出来；这个会话原来有的会留着，连上以后照旧能用。</Typography.Paragraph>}
      {owner !== undefined && rows.length > 0 && <>
      <div className="wm-gr" data-testid="grant-rows">
        {rows.length > 1 && <Row row={every} held={held} onLevel={(l) => { setSel((s) => setLevel(every, l, s)); setOpen([]); }} />}
        {rows.map(line)}
      </div>
      <Typography.Title level={5} className="wm-gr-h">只给到某张台</Typography.Title>
      <div className="wm-gr" data-testid="grant-cards">
        {cardRows.map(line)}
        {left.length > 0 && <div className="wm-gr-add">
          <Typography.Text type="secondary" className="wm-caption">{shown.length ? '再加一张，加上就是「只看」' : '点一张台，加上就是「只看」，别的台它照旧用不了'}</Typography.Text>
          <PickFew options={left.map((c) => ({ value: String(c.id), label: c.name }))} first={(recent ?? []).map((x) => x.path.split('/')[2])} show={4} rest="别的台" label="只给到哪张台" testId="grant-card-add" value={[]}
            onChange={([id]) => { const c = byId.get(Number(id)); if (c) { setAdded((a) => [...a, c.id]); setSel((s) => setLevel(cardRow(tools, c, s), 'read', s)); } }} />
        </div>}
      </div>
      {odd.length > 0 && <>
        <Typography.Title level={5} className="wm-gr-h">名单里还有</Typography.Title>
        <div className="wm-gr-list" data-testid="grant-strays">
          {odd.map((t) => <Checkbox key={t} checked={held.has(t)} onChange={() => setSel((s) => flip(s, t))} data-testid="grant-item" data-token={t}>{strayText(t, tools, session.grants_view)}</Checkbox>)}
        </div>
      </>}
      <Typography.Paragraph type="secondary" className="wm-caption wm-gr-note">查数据、改视图这类台上的工具不在这里给：打开那个台，点「管理」，进「MCP 授权」。</Typography.Paragraph>
      </>}
    </Modal>
  );
}
