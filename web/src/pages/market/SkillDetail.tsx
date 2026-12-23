/** 单个技能的页面（/market/skill/:slug）：市场里技能卡片的「查看」进来。样子照工作台的详情页。
 *  上面：名字、哪一层、族、「旧版」、现在第几版、说明；中间：正文（SKILL.md，多份文件时可以换着看，看的是哪份写在地址里）；
 *  下面：历次版本（版本号、改了什么、是不是不兼容、多大、谁审的、什么时候）。
 *  技能的标识（slug）、摘要（digest）、快照路径这类内部的东西不写在页面的字上。
 *  上一版的「技能市场」总表（/skills，按层分类）属主 2026-11-14 定了删掉：那只是 demo，没有用于生产。判断和说法在 web/src/market-view.ts。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Markdown, { type Options } from 'react-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { Button, Card, Empty, Flex, Select, Skeleton, Space, Tag, Timeline, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import './market.css';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import { getMarketSkillFile, getMarketSkills, getMarketSkillVersions } from '../../api';
import { NO_DESCRIPTION, SKILL_MAIN, initialOf, sizeLabel, skillFileOf, skillLink, skillOf, skillProblem, skillSlugs, skillVersionHistory, type SkillFile, type SkillRow } from '../../market-view';

type State = { phase: 'loading' } | { phase: 'ok'; k: SkillRow; known: string[]; history: ReturnType<typeof skillVersionHistory> | null } | { phase: 'problem'; kind: 'gone' | 'login' | 'denied' | 'error'; text: string };

/** 表格这些 GitHub 写法 react-markdown 自己不认；用已经装着的两个解析件接上，不另加依赖 */
const tables: NonNullable<Options['remarkPlugins']>[number] = function (this: { data: () => unknown }) {
  const d = this.data() as { micromarkExtensions?: unknown[]; fromMarkdownExtensions?: unknown[] };
  (d.micromarkExtensions ??= []).push(gfm());
  (d.fromMarkdownExtensions ??= []).push(gfmFromMarkdown());
};

/** 正文：看的是哪份文件写在地址里（?file=），能发给别人、刷新不丢，后退回到上一份 */
function SkillText({ slug, known }: { slug: string; known: string[] }) {
  const [params, setParams] = useSearchParams();
  const want = params.get('file') || SKILL_MAIN;
  const [again, setAgain] = useState(0);
  const [s, setS] = useState<{ want: string; status: number; f: SkillFile | null } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(want);
  useEffect(() => {
    let live = true;
    setS(null);
    void getMarketSkillFile(slug, want).then((r) => {
      if (!live) return;
      const f = skillFileOf(r.status, r.body);
      if (f) setFiles(f.files);
      setS({ want, status: r.status, f });
    });
    return () => { live = false; };
  }, [slug, want, again]);
  // 从上一份的中间点过来的：回到正文开头。要等新的一份画上去再滚，早滚了浏览器会照着下面那块卡片把位置又挪走
  useLayoutEffect(() => {
    if (!s || shown.current === s.want) return;
    shown.current = s.want;
    top.current?.scrollIntoView({ block: 'start' });
  }, [s]);
  const f = s?.f ?? null;
  const pick = (file: string) => setParams(file === SKILL_MAIN ? {} : { file });
  return <Card size="small" title="正文" data-testid="skd-text" ref={top}
    extra={files.length > 1 && <Select size="small" className="wm-skd-files" showSearch popupMatchSelectWidth={false} aria-label="看哪一份" data-testid="skd-files"
      value={want} onChange={pick} options={files.map((p) => ({ value: p, label: p }))} />}>
    {s === null ? <Skeleton active title={false} paragraph={{ rows: 8 }} />
      : f === null ? <Space data-testid="skd-text-problem" wrap>
        <Typography.Text type="secondary">{s.status !== 404 ? '读不到正文，稍后再试。' : want === SKILL_MAIN ? '这个技能还没有写正文。' : '现在这一版里没有这份文件。'}</Typography.Text>
        {s.status !== 404 ? <Button size="small" icon={<ReloadOutlined />} onClick={() => setAgain((n) => n + 1)}>再试一次</Button>
          : want !== SKILL_MAIN && <Button size="small" onClick={() => pick(SKILL_MAIN)}>看技能的说明</Button>}
      </Space>
        : f.text === null ? <Typography.Text type="secondary" data-testid="skd-text-problem">这份文件不是文字，或者太大，页面上不显示。</Typography.Text>
          : /\.(md|markdown)$/i.test(f.path)
            ? <div className="wm-kn-body" data-testid="skd-body"><Markdown remarkPlugins={[tables]} components={{
              a: ({ href, children }) => {
                const to = skillLink(href ?? '', { slug, path: f.path, files: f.files, known });
                return !to ? <>{children}</> : 'to' in to ? <Link to={to.to}>{children}</Link> : <a href={to.out} target="_blank" rel="noopener noreferrer">{children}</a>;
              },
              img: ({ alt }) => <>{alt ? `（图：${alt}）` : '（图）'}</>, // 图不取：技能里的图只在包里，外面的图不替人去连
            }}>{f.text}</Markdown></div>
            : <div className="wm-kn-body" data-testid="skd-body"><pre>{f.text}</pre></div>}
  </Card>;
}

export default function SkillDetail() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const [s, setS] = useState<State>({ phase: 'loading' });

  const load = useCallback(async () => {
    setS({ phase: 'loading' });
    const r = await getMarketSkills();
    const p = skillProblem(r.status);
    if (p) { setS({ phase: 'problem', ...p }); return; }
    const k = skillOf(r.body, slug);
    if (!k) { setS({ phase: 'problem', ...skillProblem(404)! }); return; }
    const known = skillSlugs(r.body);
    setS({ phase: 'ok', k, known, history: null });
    // 版本读不到不影响上面那块：版本那一块自己说读不到
    const v = await getMarketSkillVersions(slug);
    setS({ phase: 'ok', k, known, history: skillVersionHistory(v.status, v.body) });
  }, [slug]);
  useEffect(() => { void load(); }, [load]);

  const k = s.phase === 'ok' ? s.k : null;
  const name = k ? String(k.name || '这个技能') : '技能';
  const tags = k ? [k.family_parent, k.legacy ? '旧版' : ''].filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [];
  return <WmPage title={name} detail={name} onBack={() => navigate('/market?k=技能')}>
    <div className="wm-reading">
      {s.phase === 'loading' && <Card><Skeleton active avatar paragraph={{ rows: 3 }} /></Card>}
      {s.phase === 'problem' && <Card data-testid="skd-problem" data-kind={s.kind}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={s.text}>
          <Space>
            {s.kind === 'error' && <Button icon={<ReloadOutlined />} onClick={() => void load()}>再试一次</Button>}
            <Link to="/market?k=技能">回到工作台市场</Link>
          </Space>
        </Empty>
      </Card>}
      {k && s.phase === 'ok' && <Flex vertical gap="middle">
        <Card data-testid="skd-main">
          <Flex vertical gap="middle">
            <div className="wm-wbd-head">
              <span className="wm-mkt-ic wm-mkt-ic-initial" aria-hidden>{initialOf(name)}</span>
              <div>
                <h2 className="wm-wbd-name" data-testid="skd-name">{name}</h2>
                <Space size={6} className="wm-wbd-sub" wrap>
                  {String(k.layer_name ?? '').trim() && <span data-testid="skd-layer">{String(k.layer_name).trim()}</span>}
                  {k.active_version != null && <Tag color="blue" data-testid="skd-current">现在是第 {k.active_version} 版</Tag>}
                  <span>共 {Number(k.versions) || 0} 个版本</span>
                </Space>
              </div>
            </div>
            {String(k.description ?? '').trim()
              ? <Typography.Paragraph className="wm-wbd-desc wm-m-0" data-testid="skd-desc">{String(k.description).trim()}</Typography.Paragraph>
              : <Typography.Text type="secondary" data-testid="skd-desc">{NO_DESCRIPTION}</Typography.Text>}
            {tags.length > 0 && <div className="wm-mkt-tags" data-testid="skd-tags">{tags.map((t) => <span key={t} className="wm-mkt-tag">{t}</span>)}</div>}
          </Flex>
        </Card>
        {k.active_version != null && <SkillText key={slug} slug={slug} known={s.known} />}
        <Card size="small" title="历次版本" data-testid="skd-versions">
          {s.history === null ? <Skeleton active title={false} paragraph={{ rows: 3 }} />
            : s.history.message !== null ? <Typography.Text type="secondary">{s.history.message}</Typography.Text>
              : <Timeline items={s.history.versions.map((v) => ({
                color: v.breaking ? 'red' : v.active ? 'blue' : 'gray',
                children: <div data-testid="skd-version">
                  <Space size={8} wrap>
                    <Typography.Text strong>第 {v.version} 版</Typography.Text>
                    {v.active && <Tag color="blue">现在用的</Tag>}
                    {v.breaking && <Tag color="error">和上一版不兼容</Tag>}
                    {v.at && <RelTime value={v.at} />}
                  </Space>
                  <Typography.Paragraph className="wm-mb-0 wm-mt-1">{v.changelog || '没写改了什么'}</Typography.Paragraph>
                  <Typography.Text type="secondary" className="wm-caption">
                    {[v.files > 0 ? `${v.files} 个文件` : '', sizeLabel(v.bytes), v.reviewer ? `${v.reviewer} 审过` : ''].filter(Boolean).join(' · ')}
                  </Typography.Text>
                </div>,
              }))} />}
        </Card>
        <Typography.Text type="secondary" className="wm-caption" data-testid="skd-howto">技能由 AI 员工按需装上用；发布新版本走命令行，这里只看。</Typography.Text>
      </Flex>}
    </div>
  </WmPage>;
}
