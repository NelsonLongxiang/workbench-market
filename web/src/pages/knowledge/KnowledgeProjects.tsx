/** 经验库的「项目对应的领域」（/knowledge/projects，统筹认的偏离：原型里没有这一页；原来对的是部门，属主 2026-12-21 清退部门后改选领域）。
 *  数据是 GET /api/knowledge/project-depts（#729，只有管理层和属主看得到、改得了；改了服务端记一行）。
 *  #1222：review-* 评审过程项目按归属并入对应正式项目，其余版本/提交类过程项目折叠为一行可批量设置；
 *  未对应领域的项目给出建议领域，负责人只需点「确认采用」即可落库。
 *  领域的标识只当下拉的值、在 PUT 里回传，不写在页面的字上。看不了的人（403）只说一句为什么，不出表。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, App, Button, Card, Empty, List, Select, Skeleton, Space, Table, Tag, Typography } from 'antd';
import { paging } from '../../paging';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import { getProjectDepts, putProjectDept } from '../../api';
import {
  NO_DEPT,
  asProjectDepts,
  effectiveSuggestion,
  groupProjectDepts,
  projectDeptLogLine,
  projectDeptSaveError,
  projectDeptText,
  projectDeptsProblem,
  projectDeptsSummary,
  type ProjectDept,
  type ProjectDeptGroupRow,
  type ProjectDepts,
} from '../../knowledge-view';

type State = { phase: 'loading' } | { phase: 'ok'; data: ProjectDepts } | { phase: 'error'; status: number };
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const CLEAR = '';

export default function KnowledgeProjects() {
  const { message } = App.useApp();
  const [s, setS] = useState<State>({ phase: 'loading' });
  const [saving, setSaving] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setS({ phase: 'loading' });
    const r = await getProjectDepts();
    setS(r.status === 200 ? { phase: 'ok', data: asProjectDepts(r.body) } : { phase: 'error', status: r.status });
  }, []);
  useEffect(() => { void load(); }, [load]);

  /** 更新一个或一组项目的领域对应（沿用单项目 PUT 接口，逐条留痕） */
  const changeBatch = async (targets: readonly ProjectDept[], value: string, savingKey: string, label: string) => {
    const department = value === CLEAR ? null : value;
    const toUpdate = targets.filter((p) => (p.department?.id ?? null) !== department || p.department_missing);
    if (toUpdate.length === 0) return;
    setSaving(savingKey);
    let latestBody: unknown = null;
    let updatedCount = 0;
    let firstError: { status: number; body: unknown } | null = null;
    for (const p of toUpdate) {
      const r = await putProjectDept(p.project, department);
      if (r.status === 200) {
        latestBody = r.body;
        updatedCount++;
      } else {
        firstError = { status: r.status, body: r.body };
        break;
      }
    }
    setSaving(null);
    if (latestBody !== null) {
      setS({ phase: 'ok', data: asProjectDepts(latestBody) });
    }
    if (firstError) {
      void message.error(projectDeptSaveError(firstError.status, firstError.body));
      return;
    }
    if (targets.length === 1) {
      void message.success(department === null ? `「${label}」不再对应领域，这个项目的经验只给管理层看` : '改好了');
    } else {
      void message.success(department === null
        ? `已将「${label}」下 ${updatedCount} 个项目改为只给管理层看`
        : `已将「${label}」下 ${updatedCount} 个项目统一对应到所选领域`);
    }
  };

  const rows = useMemo(
    () => (s.phase === 'ok' ? groupProjectDepts(s.data.projects, s.data.departments) : []),
    [s],
  );
  const expandedRow = useMemo(
    () => (expandedKey ? rows.find((r) => r.key === expandedKey && r.children.length > 0) ?? null : null),
    [rows, expandedKey],
  );

  let body;
  if (s.phase === 'loading') body = <Card data-testid="kp-loading"><Skeleton active paragraph={{ rows: 5 }} /></Card>;
  else if (s.phase === 'error') {
    const p = projectDeptsProblem(s.status)!;
    body = <div data-testid="kp-problem">{s.status === 403
      ? <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={p.text}><Link to="/knowledge"><Button>回经验库</Button></Link></Empty></Card>
      : <Alert type={p.retry ? 'warning' : 'info'} showIcon message={p.text} action={p.retry ? <Button size="small" onClick={() => void load()}>再试一次</Button> : undefined} />}</div>;
  } else {
    const { projects, log, departments } = s.data;
    const summary = projectDeptsSummary(projects);
    const options = [{ value: CLEAR, label: NO_DEPT }, ...departments.map((d) => ({ value: d.id, label: d.name }))];
    const showSummaryBanner = summary.reviewCount > 0 || (summary.total > 0 && summary.unmappedCount === summary.total);

    body = <Space direction="vertical" size={16} className="wm-w-full">
      <Typography.Paragraph type="secondary" className="wm-mb-0" data-testid="kp-intro">
        经验库里有项目、没写谁能看的条目，按这张表归到对应领域：被授予这个领域的人能看。不对应领域的，只给管理层看。改了会记下来。
      </Typography.Paragraph>
      {showSummaryBanner && (
        <Alert
          type={summary.unmappedCount > 0 ? 'warning' : 'info'}
          showIcon
          data-testid="kp-summary"
          message={
            summary.reviewCount > 0
              ? `共 ${summary.formalCount} 个正式项目，另有 ${summary.reviewCount} 个评审过程项目已自动归并（${summary.unmappedCount} 个尚未对应领域）`
              : `当前 ${summary.total} 个项目均未对应领域，领域里的人暂时看不到对应经验`
          }
          description="已为可识别的项目给出建议领域，点击「确认采用」即可一键设置；也可以直接从下拉菜单选择领域。"
        />
      )}
      {projects.length === 0
        ? <Card data-testid="kp-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="经验库里还没有带项目的条目。" /></Card>
        : <Card size="small" data-testid="kp-table"><Table<ProjectDeptGroupRow> className="wm-table-narrow" rowKey="key" pagination={paging(rows.length)} dataSource={rows} size="middle"
          columns={[
            {
              title: '项目', dataIndex: 'project',
              render: (_: unknown, row) => {
                const isExpanded = expandedKey === row.key;
                const toggle = () => setExpandedKey(isExpanded ? null : row.key);
                if (row.kind === 'review-group') {
                  return (
                    <Space direction="vertical" size={2}>
                      <Space size={6} wrap>
                        <Typography.Text strong data-testid="kp-review-group">{row.project}</Typography.Text>
                        <Tag>{row.children.length} 个过程项目</Tag>
                        <Button size="small" type="link" onClick={toggle} data-testid="kp-review-toggle">
                          {isExpanded ? '收起明细' : '展开查看明细'}
                        </Button>
                      </Space>
                      <Typography.Text type="secondary" className="wm-caption">
                        按版本或提交命名的评审过程项目已折叠为一行，可在此批量设置领域
                      </Typography.Text>
                    </Space>
                  );
                }
                return (
                  <Space size={6} wrap>
                    <Typography.Text strong data-testid="kp-project">{row.project}</Typography.Text>
                    {row.children.length > 0 && (
                      <>
                        <Tag>含 {row.children.length} 个评审过程项目</Tag>
                        <Button size="small" type="link" onClick={toggle} data-testid="kp-children-toggle">
                          {isExpanded ? '收起明细' : '查看明细'}
                        </Button>
                      </>
                    )}
                  </Space>
                );
              },
            },
            {
              title: '对应的领域', key: 'dept', width: 340,
              render: (_: unknown, row) => {
                const targets = row.kind === 'formal' ? [row.primary, ...row.children] : row.children;
                const totalCount = targets.length;
                const selectVal = row.mixed
                  ? undefined
                  : (row.department_missing ? undefined : row.department?.id ?? CLEAR);
                const placeholder = row.mixed
                  ? `已分别设置（${row.mappedCount}/${totalCount}），选领域可统一`
                  : '选一个领域';
                const t = projectDeptText(row);
                const sug = row.suggested_department;
                return (
                  <Space direction="vertical" size={4} className="wm-w-full">
                    <Select<string>
                      className="wm-w-full"
                      data-testid="kp-select"
                      aria-label={`「${row.project}」对应的领域`}
                      value={selectVal}
                      placeholder={placeholder}
                      options={options}
                      loading={saving === row.key}
                      disabled={saving !== null}
                      onChange={(v) => void changeBatch(targets, v, row.key, row.project)}
                    />
                    {t.warn && <Tag color="warning" data-testid="kp-missing">{t.text}</Tag>}
                    {sug && (
                      <Space size={4} wrap data-testid="kp-suggest">
                        <Typography.Text type="secondary" className="wm-caption">
                          建议：{sug.name}（{sug.reason}）
                        </Typography.Text>
                        <Button
                          size="small"
                          type="link"
                          loading={saving === row.key}
                          disabled={saving !== null}
                          data-testid="kp-confirm-suggest"
                          onClick={() => void changeBatch(targets, sug.id, row.key, row.project)}
                        >
                          确认采用
                        </Button>
                      </Space>
                    )}
                  </Space>
                );
              },
            },
            { title: '条目', dataIndex: 'totalItems', width: 80, align: 'right', render: (n: number) => <span className="wm-num">{n}</span> },
            { title: '上次改', dataIndex: 'updated_at', width: 120, render: (v: number | null) => (v === null ? <Typography.Text type="secondary">没改过</Typography.Text> : <RelTime value={iso(v)} />) },
          ]} /></Card>}

      {expandedRow && (
        <Card
          size="small"
          data-testid="kp-review-detail"
          title={`${expandedRow.project}明细（${expandedRow.children.length} 个过程项目）`}
          extra={<Button size="small" type="link" onClick={() => setExpandedKey(null)}>收起</Button>}
        >
          <Table<ProjectDept>
            rowKey="project"
            pagination={paging(expandedRow.children.length)}
            size="small"
            dataSource={expandedRow.children}
            columns={[
              { title: '过程项目', dataIndex: 'project', render: (v: string) => <Typography.Text className="wm-mono">{v}</Typography.Text> },
              {
                title: '对应的领域', key: 'dept', width: 320,
                render: (_: unknown, p) => {
                  const t = projectDeptText(p);
                  const sug = effectiveSuggestion(p, departments);
                  return (
                    <Space direction="vertical" size={4} className="wm-w-full">
                      <Select<string>
                        className="wm-w-full"
                        aria-label={`「${p.project}」对应的领域`}
                        value={p.department_missing ? undefined : p.department?.id ?? CLEAR}
                        placeholder="选一个领域"
                        options={options}
                        loading={saving === p.project}
                        disabled={saving !== null}
                        onChange={(v) => void changeBatch([p], v, p.project, p.project)}
                      />
                      {t.warn && <Tag color="warning">{t.text}</Tag>}
                      {sug && (
                        <Space size={4} wrap>
                          <Typography.Text type="secondary" className="wm-caption">建议：{sug.name}</Typography.Text>
                          <Button
                            size="small"
                            type="link"
                            loading={saving === p.project}
                            disabled={saving !== null}
                            onClick={() => void changeBatch([p], sug.id, p.project, p.project)}
                          >
                            确认采用
                          </Button>
                        </Space>
                      )}
                    </Space>
                  );
                },
              },
              { title: '条目', dataIndex: 'items', width: 80, align: 'right', render: (n: number) => <span className="wm-num">{n}</span> },
              { title: '上次改', dataIndex: 'updated_at', width: 120, render: (v: number | null) => (v === null ? <Typography.Text type="secondary">没改过</Typography.Text> : <RelTime value={iso(v)} />) },
            ]}
          />
        </Card>
      )}

      <Card size="small" title="改动记录" data-testid="kp-log">
        {log.length === 0
          ? <Typography.Text type="secondary">还没有人改过。</Typography.Text>
          : <List size="small" dataSource={log} renderItem={(l, i) => <List.Item key={i} data-testid="kp-log-row">
            <Space size={8} wrap><RelTime value={iso(l.at)} /><span>{projectDeptLogLine(l)}</span></Space>
          </List.Item>} />}
      </Card>
    </Space>;
  }

  return <WmPage trail={[{ title: '项目对应的领域' }]}>
    <div className="wm-reading">{body}</div>
  </WmPage>;
}
