/** 经验库「我的选择」面板：一行一条，新的在上，按名字找、按会话筛，点开右栏看全。
 *  全页只用鼠标即可走完，只为桌面端设计；全部色彩使用已有设计令牌；页面不出现任何内部代号。 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Card, Empty, Input, List, Select, Skeleton, Space, Tag, Typography } from 'antd';
import { CheckCircleOutlined, CloseCircleOutlined, SearchOutlined } from '@ant-design/icons';
import RelTime from '../../components/RelTime';
import { getOwnerChoice, getOwnerChoices } from '../../api';
import {
  asChoiceItem,
  asChoiceList,
  askerDisplay,
  choiceOutcomePreview,
  choicesProblem,
  followBadge,
  followComparisonText,
  formatChoiceTime,
  sessionDisplay,
  type OwnerChoiceItem,
  type OwnerChoiceListData,
} from '../../owner-choices-view';
import { lessonAt } from '../../owner-lessons-view';

const PAGE_SIZE = 10;

const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'session-question', label: '会话选择题' },
  { value: 'draft-todo', label: '待定事项' },
  { value: 'attention', label: '关注答复' },
];

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error'; status: number }
  | { phase: 'ok'; data: OwnerChoiceListData };

function ChoiceDetail({ item }: { item: OwnerChoiceItem }) {
  const badge = followBadge(item.followed_recommended);
  const selectedSet = new Set(item.selected);
  return (
    <div className="wm-kn-choice-detail" data-testid="kn-choice-detail" data-choice-id={item.id}>
      <Space size={8} wrap className="wm-kn-choice-detail-tags">
        <Tag color="blue">{item.category_label}</Tag>
        {item.harness_label && <Tag>{item.harness_label}</Tag>}
        {badge
          ? <Tag color={badge.tone} icon={item.followed_recommended ? <CheckCircleOutlined /> : <CloseCircleOutlined />} data-testid="kn-choice-follow">{badge.text}</Tag>
          : (!item.recommended && !item.advice)
            ? <Tag data-testid="kn-choice-follow">无推荐项</Tag>
            : null}
      </Space>

      <Typography.Title level={4} className="wm-kn-choice-question" data-testid="kn-choice-detail-question">
        {item.question}
      </Typography.Title>
      {item.detail && (
        <Typography.Paragraph type="secondary" className="wm-kn-choice-subtext">
          {item.detail}
        </Typography.Paragraph>
      )}

      <dl className="wm-kn-choice-meta">
        <div>
          <dt>哪个会话</dt>
          <dd data-testid="kn-choice-detail-session">{sessionDisplay(item)}</dd>
        </div>
        <div>
          <dt>谁问的</dt>
          <dd>{askerDisplay(item.asker)}</dd>
        </div>
        <div>
          <dt>什么时候</dt>
          <dd data-testid="kn-choice-detail-time">
            <span>{formatChoiceTime(item.created_at)}</span>
            <span className="wm-kn-choice-rel"><RelTime value={item.created_at} /></span>
          </dd>
        </div>
        <div>
          <dt>与推荐对比</dt>
          <dd data-testid="kn-choice-detail-compare">{followComparisonText(item)}</dd>
        </div>
      </dl>

      {(item.recommended || item.advice) && (
        <div className="wm-kn-choice-section" data-testid="kn-choice-detail-rec">
          <div className="wm-kn-choice-section-title">推荐哪个</div>
          <div className="wm-kn-choice-box">
            {item.recommended && <Typography.Text strong>{item.recommended}</Typography.Text>}
            {item.advice && (
              <Typography.Paragraph type="secondary" className="wm-mb-0">
                {item.advice}
              </Typography.Paragraph>
            )}
          </div>
        </div>
      )}

      <div className="wm-kn-choice-section" data-testid="kn-choice-detail-options">
        <div className="wm-kn-choice-section-title">有哪几个选项</div>
        {item.options.length > 0 ? (
          <ul className="wm-kn-choice-opt-list">
            {item.options.map((opt, idx) => {
              const picked = selectedSet.has(opt.label);
              return (
                <li key={idx} className={picked ? 'wm-kn-choice-opt picked' : 'wm-kn-choice-opt'}>
                  <div className="wm-kn-choice-opt-head">
                    <Typography.Text strong={picked}>{opt.label}</Typography.Text>
                    <Space size={4}>
                      {opt.recommended && <Tag color="blue">推荐</Tag>}
                      {picked && <Tag color="success">已选</Tag>}
                    </Space>
                  </div>
                  {opt.description && (
                    <Typography.Text type="secondary" className="wm-caption">{opt.description}</Typography.Text>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Typography.Text type="secondary">当时没有固定选项（自由答复）</Typography.Text>
        )}
      </div>

      <div className="wm-kn-choice-section" data-testid="kn-choice-detail-answer">
        <div className="wm-kn-choice-section-title">我的选择</div>
        <div className="wm-kn-choice-box">
          {item.action === 'drop' && <Typography.Text strong>点了「不用」</Typography.Text>}
          {item.action === 'skip' && <Typography.Text strong>跳过，让它自己定</Typography.Text>}
          {item.action !== 'drop' && item.action !== 'skip' && item.selected.length > 0 && (
            <div className="wm-kn-choice-picked-line">
              <Typography.Text strong>{item.selected.join('、')}</Typography.Text>
            </div>
          )}
          {item.custom && (
            <div className="wm-kn-choice-custom">
              <Typography.Text type="secondary" className="wm-caption">
                {item.action === 'custom' ? '自己写的内容' : '附言或理由'}
              </Typography.Text>
              <Typography.Paragraph className="wm-mb-0 wm-kn-choice-custom-body">
                {item.custom}
              </Typography.Paragraph>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function OwnerChoicesPanel({
  selectedId,
  onSelect,
  onCountChange,
  from,
}: {
  selectedId: string | null;
  /** 换了一条；翻页、换筛选时是 null：右边回到那一页的头一条 */
  onSelect: (id: string | null) => void;
  onCountChange?: (n: number) => void;
  /** 从哪一条经验点过来的：上面留一个回去的口子 */
  from: string | null;
}) {
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [sessionFilter, setSessionFilter] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });

  const currentCursor = cursorStack.length > 0 ? cursorStack[cursorStack.length - 1] : '';

  const turnTo = useCallback((next: (was: string[]) => string[]) => {
    setCursorStack(next);
    onSelect(null);
  }, [onSelect]);
  const resetPaging = useCallback(() => turnTo(() => []), [turnTo]);

  useEffect(() => {
    let active = true;
    setState({ phase: 'loading' });
    void getOwnerChoices({
      q: appliedSearch || undefined,
      session: sessionFilter || undefined,
      source: sourceFilter || undefined,
      cursor: currentCursor || undefined,
      limit: PAGE_SIZE,
    }).then((r) => {
      if (!active) return;
      if (r.status === 200) {
        const data = asChoiceList(r.body);
        setState({ phase: 'ok', data });
        onCountChange?.(data.all_count);
      } else {
        setState({ phase: 'error', status: r.status });
      }
    });
    return () => { active = false; };
  }, [appliedSearch, sessionFilter, sourceFilter, currentCursor, retry, onCountChange]);

  const items = state.phase === 'ok' ? state.data.items : [];
  // 地址指着的那一次不在这一页（从一条经验点过来的，常常是很早以前选的）：单独读它，不拿头一条顶替
  const far = state.phase === 'ok' && selectedId && !items.some((x) => x.id === selectedId) ? selectedId : '';
  const [lone, setLone] = useState<{ id: string; status: number; item: OwnerChoiceItem | null } | null>(null);
  useEffect(() => {
    if (!far) return;
    let active = true;
    setLone(null);
    void getOwnerChoice(far).then((r) => {
      if (active) setLone({ id: far, status: r.status, item: r.status === 200 ? asChoiceItem((r.body as { choice?: unknown } | null)?.choice) : null });
    });
    return () => { active = false; };
  }, [far, retry]);

  const applySearch = (val: string) => {
    resetPaging();
    setAppliedSearch(val.trim());
  };

  const clearAllFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setSessionFilter('');
    setSourceFilter('');
    resetPaging();
  };

  const hasFilter = Boolean(appliedSearch || sessionFilter || sourceFilter);

  if (state.phase === 'error') {
    const prob = choicesProblem(state.status);
    return (
      <Alert
        type={prob?.retry ? 'warning' : 'info'}
        showIcon
        data-testid="kn-choices-problem"
        message={prob?.text ?? '暂时读不到我的选择。'}
        action={prob?.retry ? <Button onClick={() => setRetry((n) => n + 1)}>再试一次</Button> : undefined}
      />
    );
  }

  const data = state.phase === 'ok' ? state.data : null;
  const activeItem = far ? (lone?.id === far ? lone.item : null) : items.find((x) => x.id === selectedId) ?? items[0] ?? null;

  const sessionOptions = [
    { value: '', label: '全部会话' },
    ...(data?.sessions ?? []).map((s) => ({
      value: s.session,
      label: `${s.label}（${s.count}）`,
    })),
    { value: '__none__', label: '非会话（关注答复）' },
  ];

  return (
    <Space direction="vertical" size={16} className="wm-w-full" data-testid="kn-choices-panel">
      <div className="wm-kn-choice-bar" data-testid="kn-choices-toolbar">
        <Input.Search
          className="wm-kn-choice-search"
          value={searchInput}
          placeholder="按名字、问题或选项找"
          allowClear
          enterButton={<><SearchOutlined /> 查找</>}
          onChange={(e) => {
            const v = e.target.value;
            setSearchInput(v);
            if (!v) applySearch('');
          }}
          onSearch={applySearch}
          data-testid="kn-choices-search"
        />
        <Select
          className="wm-kn-choice-select"
          value={sessionFilter}
          options={sessionOptions}
          onChange={(v) => { resetPaging(); setSessionFilter(v ?? ''); }}
          aria-label="按会话筛选"
          data-testid="kn-choices-session-filter"
        />
        <Select
          className="wm-kn-choice-source"
          value={sourceFilter}
          options={SOURCE_OPTIONS}
          onChange={(v) => { resetPaging(); setSourceFilter(v ?? ''); }}
          aria-label="按来源筛选"
          data-testid="kn-choices-source-filter"
        />
        {hasFilter && (
          <Button onClick={clearAllFilters} data-testid="kn-choices-reset">重置筛选</Button>
        )}
        {data && (
          <Typography.Text type="secondary" className="wm-kn-choice-count" data-testid="kn-choices-total">
            共 {data.total} 条
          </Typography.Text>
        )}
      </div>

      {state.phase === 'loading' ? (
        <Card data-testid="kn-choices-loading"><Skeleton active paragraph={{ rows: 5 }} /></Card>
      ) : items.length === 0 ? (
        <Card data-testid="kn-choices-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={hasFilter ? '没有符合当前筛选的选择记录。' : '还没有自动留底的选择记录。以后你在会话页答题、点待定事项或处理关注卡片时，会自动出现在这里。'}
          >
            {hasFilter && <Button onClick={clearAllFilters}>查看全部选择</Button>}
          </Empty>
        </Card>
      ) : (
        <div className="wm-one wm-wi" data-testid="kn-choices-workspace">
          <div className="wm-wi-list">
            <Space direction="vertical" size={16} className="wm-w-full">
              <Card size="small" className="wm-kn-list" data-testid="kn-choices-list">
                <List
                  dataSource={items}
                  rowKey="id"
                  renderItem={(item) => {
                    const isSelected = activeItem?.id === item.id;
                    const badge = followBadge(item.followed_recommended);
                    return (
                      <List.Item
                        data-testid="kn-choice-item"
                        data-choice-id={item.id}
                        aria-current={isSelected ? 'true' : undefined}
                        className={isSelected ? 'wm-wi-row on wm-kn-choice-row' : 'wm-wi-row wm-kn-choice-row'}
                        onClick={() => onSelect(item.id)}
                      >
                        <div className="wm-kn-choice-row-inner">
                          <div className="wm-kn-choice-row-main">
                            <span className="wm-kn-choice-row-title wm-clamp-1">{item.question}</span>
                            <span className="wm-kn-choice-row-outcome wm-clamp-1">{choiceOutcomePreview(item)}</span>
                          </div>
                          <div className="wm-kn-choice-row-meta wm-caption">
                            <Tag>{item.category_label}</Tag>
                            {badge && <Tag color={badge.tone}>{badge.short}</Tag>}
                            <Typography.Text type="secondary" className="wm-caption wm-clamp-1">
                              {sessionDisplay(item)}
                            </Typography.Text>
                            <span className="wm-kn-choice-row-time"><RelTime value={item.created_at} /></span>
                          </div>
                        </div>
                      </List.Item>
                    );
                  }}
                />
              </Card>
              {(cursorStack.length > 0 || data?.next_cursor) && (
                <Space wrap data-testid="kn-choices-pagination">
                  <Typography.Text type="secondary">第 {cursorStack.length + 1} 页 · 共 {data?.total ?? 0} 条</Typography.Text>
                  <Button
                    disabled={cursorStack.length === 0}
                    onClick={() => turnTo((prev) => prev.slice(0, -1))}
                    data-testid="kn-choices-prev"
                  >
                    上一页
                  </Button>
                  <Button
                    disabled={!data?.next_cursor}
                    onClick={() => { const next = data?.next_cursor; if (next) turnTo((prev) => [...prev, next]); }}
                    data-testid="kn-choices-next"
                  >
                    下一页
                  </Button>
                </Space>
              )}
            </Space>
          </div>
          <section className="wm-one-detail wm-wi-detail" aria-label="这条选择的详情" data-testid="kn-choices-detail-pane">
            {from && selectedId && <div className="wm-kn-panel-head"><Link to={lessonAt(from)} className="wm-tap" data-back data-testid="kn-choice-back">← 回到那条经验</Link></div>}
            {activeItem ? <ChoiceDetail item={activeItem} />
              : lone?.id === far
                ? <Alert type="warning" showIcon data-testid="kn-choice-missing" message={lone.status === 404 ? '没有这一次选择。' : '这一次暂时读不到。'} action={lone.status === 404 ? undefined : <Button onClick={() => setRetry((n) => n + 1)}>再试一次</Button>} />
                : <Skeleton active paragraph={{ rows: 5 }} />}
          </section>
        </div>
      )}
    </Space>
  );
}
