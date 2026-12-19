import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Checkbox, Descriptions, Drawer, Empty, Space, Table, Tabs, Tag, Typography } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { apiFetch } from '../admin-token';
import { downloadAuthed } from '../api';

interface AppDataRow { id: number; data: Record<string, unknown>; created_by: string; created_at: string }
/** stale_since（#1587）：空 = 不陈旧；有值 = 从哪天起没人下载（ISO）。每天一次的后台任务打上，只标记不删，被下载后清空 */
interface AppFileRow { id: number; original_name: string; mime: string; size: number; created_by: string; created_at: string; stale_since?: string; url: string }

const STALE_LABEL = '久未使用';

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** 自产台提交数据查看器（派单 direct-22838fab 的 UI 补齐）：
 *  数据行（POST /api/apps/<slug>/data）+ 文件行（/files）——同源读，游标分页「加载更多」。读台数据要管理员：经 apiFetch 带口令头，
 *  下载也带头（Blob），不用裸链接（顶层导航带不了口令头）。 */
export default function AppDataDrawer({ slug, title, open, onClose }: { slug: string; title?: string; open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<AppDataRow[]>([]);
  const [files, setFiles] = useState<AppFileRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState<{ data: number | null; files: number | null }>({ data: null, files: null });
  /** #1587：只看久未使用的文件。只作用于文件请求，表单数据不受影响 */
  const [staleOnly, setStaleOnly] = useState(false);
  /** 文件请求的序号：快速连点筛选时，先发后到的那一份不能盖掉新的（回来时对不上号就丢） */
  const fileSeq = useRef(0);

  /** 文件一页。stale 显式传进来、不读闭包里的状态：切换筛选的那一刻要立刻按新值请求，等不到下一次渲染 */
  const loadFiles = useCallback(async (append: boolean, stale: boolean, before: number | null) => {
    if (!slug) return { items: [] as AppFileRow[], next: null as number | null, stale: false };
    const seq = ++fileSeq.current;
    const r = await apiFetch(`/api/apps/${slug}/files?limit=20${stale ? '&stale=true' : ''}${append && before ? `&before_id=${before}` : ''}`);
    if (!r.ok) throw new Error(`文件 HTTP ${r.status}`);
    const j = await r.json();
    return { items: j.items as AppFileRow[], next: j.has_more ? j.next_before_id : null, stale, seq };
  }, [slug]);

  const load = useCallback(async (append = false, stale = staleOnly) => {
    if (!slug) return;
    setLoading(true);
    try {
      const q = new URLSearchParams({ limit: '20' });
      if (append && more.data) q.set('before_id', String(more.data));
      const [dr, fr] = await Promise.all([
        apiFetch(`/api/apps/${slug}/data?${q.toString()}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`数据 HTTP ${r.status}`)))),
        loadFiles(append, stale, append ? more.files : null),
      ]);
      // 文件那一份若已被更新的请求取代（快速连点筛选），不采纳：否则先发后到的旧结果会盖掉新的
      const filesFresh = fr.seq === fileSeq.current;
      setRows((prev) => (append ? [...prev, ...dr.items] : dr.items));
      if (filesFresh) setFiles((prev) => (append ? [...prev, ...fr.items] : fr.items));
      setMore({ data: dr.has_more ? dr.next_before_id : null, files: filesFresh ? fr.next : more.files });
    } catch (e) {
      message.error(`加载失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [slug, more.data, more.files, staleOnly, message, loadFiles]);

  /** 切换「只看久未使用」：只重载文件（表单数据不受影响），并且从头加载——游标是筛选后那个集合里的，不能沿用切换前的 */
  const toggleStaleOnly = useCallback(async (v: boolean) => {
    setStaleOnly(v);
    setLoading(true);
    try {
      const fr = await loadFiles(false, v, null);
      // 回来时筛选已被再点过：这一份是旧的，丢掉（以最新的那次为准）
      if (fr.seq !== fileSeq.current) return;
      setFiles(fr.items);
      setMore((m) => ({ ...m, files: fr.next }));
    } catch (e) {
      message.error(`加载失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [loadFiles, message]);

  useEffect(() => {
    // 换一个台、或者关了再开：筛选复位成「关」，上一次的勾选不带到下一个台
    if (open) { setRows([]); setFiles([]); setMore({ data: null, files: null }); setStaleOnly(false); void load(false, false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, slug]);

  const dataCols = [
    { title: '#', dataIndex: 'id', width: 64, render: (v: number) => <Typography.Text className="wm-mono wm-caption">{v}</Typography.Text> },
    {
      title: '内容', dataIndex: 'data',
      render: (d: Record<string, unknown>) => (
        <div className="wm-appdata-cell">
          <pre className="wm-mono wm-caption wm-m-0 wm-prewrap wm-break">{JSON.stringify(d, null, 1)}</pre>
        </div>
      ),
    },
    { title: '提交者', dataIndex: 'created_by', width: 110, render: (v: string) => v || <Typography.Text type="secondary">—</Typography.Text> },
    { title: '时间', dataIndex: 'created_at', width: 150, render: (v: string) => <Typography.Text type="secondary" className="wm-caption">{v}</Typography.Text> },
  ];

  const fileCols = [
    {
      title: '文件', dataIndex: 'original_name',
      render: (v: string, r: AppFileRow) => (
        // 名字占一行、角标在名字下方：挤在同一行会把名字折成两行（列宽是其余几列让出来的，见下）
        <div className="wm-col-gap-1">
          <Typography.Text className="wm-mono wm-caption wm-break">{v}</Typography.Text>
          {r.stale_since ? <Tag color="warning" className="wm-appdata-stale" data-testid="appdata-stale-tag" title={`从 ${r.stale_since.slice(0, 10)} 起没人下载：只是标记，文件还在，下载后标记自动清空`}>{STALE_LABEL}</Tag> : null}
        </div>
      ),
    },
    // 各列宽度是这一片之前的原值，没有改：抽屉 736px 宽时，完整 MIME（约 146px）和「文件名一行」放不下两者，
    // 这是既有的取舍，不在这一片里单方面定（界面上量过：类型列 120 时文件名列 173px、名字一行，但 MIME 被裁）。
    { title: '类型', dataIndex: 'mime', width: 140, render: (v: string) => <Tag>{v || 'octet-stream'}</Tag> },
    { title: '大小', dataIndex: 'size', width: 90, render: (v: number) => <Typography.Text className="wm-mono wm-caption">{fmtSize(v)}</Typography.Text> },
    { title: '提交者', dataIndex: 'created_by', width: 100, render: (v: string) => v || <Typography.Text type="secondary">—</Typography.Text> },
    { title: '时间', dataIndex: 'created_at', width: 150, render: (v: string) => <Typography.Text type="secondary" className="wm-caption">{v}</Typography.Text> },
    {
      title: '', width: 70, render: (_: unknown, r: AppFileRow) => (
        <Button size="small" type="link" icon={<DownloadOutlined />} onClick={() => { downloadAuthed(r.url, r.original_name || 'file').catch((e: Error) => message.error(`下载失败：${e.message}`)); }}>下载</Button>
      ),
    },
  ];

  return (
    <Drawer
      title={<Space>提交数据 · <Typography.Text className="wm-mono wm-text-body">{slug}</Typography.Text>{title ? <Typography.Text type="secondary" className="wm-caption">{title}</Typography.Text> : null}</Space>}
      size="large"
      open={open}
      onClose={onClose}
      extra={<Button icon={<ReloadOutlined />} onClick={() => void load(false)} loading={loading}>刷新</Button>}
    >
      <Descriptions size="small" column={2} className="wm-mb-3"
        items={[
          { key: 'd', label: '数据行', children: <b>{rows.length}</b> },
          { key: 'f', label: '文件', children: <b>{files.length}</b> },
        ]}
      />
      <Tabs
        items={[
          {
            key: 'data', label: '表单数据',
            children: rows.length ? (
              <>
                <Table rowKey="id" size="small" columns={dataCols} dataSource={rows} pagination={false} loading={loading} />
                {more.data ? <Button block className="wm-mt-3" onClick={() => void load(true)} loading={loading}>加载更多</Button> : null}
              </>
            ) : <Empty description="还没有提交数据 —— 台页面的表单点「提交到服务器」后会出现在这里（或经 POST /api/apps/:slug/data 写入）" />,
          },
          {
            key: 'files', label: '文件',
            children: (
              <>
                {/* #1587：只看久未使用的。放在表格上方，勾上从头重新加载 */}
                <Checkbox className="wm-mb-2" checked={staleOnly} onChange={(e) => toggleStaleOnly(e.target.checked)} data-testid="appdata-stale-only">{`只看${STALE_LABEL}`}</Checkbox>
                {files.length ? (
                  <>
                    <Table rowKey="id" size="small" columns={fileCols} dataSource={files} pagination={false} loading={loading} />
                    {more.files ? <Button block className="wm-mt-3" onClick={() => void load(true)} loading={loading}>加载更多</Button> : null}
                  </>
                ) : (loading ? null : <Empty description={staleOnly ? `没有${STALE_LABEL}的文件` : '还没有提交文件 —— POST /api/apps/:slug/files（multipart，任意类型 ≤100MB）'} />)}
              </>
            ),
          },
        ]}
      />
    </Drawer>
  );
}
