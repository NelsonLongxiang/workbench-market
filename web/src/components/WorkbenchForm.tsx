import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Space, Typography } from 'antd';
import { ModalForm, ProFormDependency, ProFormDigit, ProFormSelect, ProFormSwitch, ProFormText, ProFormTextArea } from '@ant-design/pro-components';
import { api } from '../api';
import { apiFetch } from '../admin-token';
import type { Workbench, WorkbenchType } from '../types';
import { loginShown } from '../portal-logins';
import { COPY_PURPOSE_EXTRA, copyWorkbenchInitial, purposeRules } from '../market-view';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

interface CookieSetInfo {
  id: number; label: string; cookie_count: number; active: number;
  all_expired: boolean; soonest_exp_days: number | null; created_at: string;
}

export interface WorkbenchFormParams {
  types: WorkbenchType[];
  /** 编辑目标（有 id） */
  initial?: Workbench;
  /** 复制来源：预填其全部字段，名称加 (副本)，按新增提交 */
  copySource?: Workbench;
  onSaved: () => void;
}

export default function WorkbenchDialog({ state, dialog }: {
  state: DialogState<WorkbenchFormParams>;
  dialog: RegisteredDialog<WorkbenchFormParams>;
}) {
  if (!state.params) return null;
  return <WorkbenchForm {...state.params} open={state.open} onClose={dialog.close} />;
}

function WorkbenchForm({ open, types, initial, copySource, onClose, onSaved }: WorkbenchFormParams & {
  open: boolean;
  onClose: () => void;
}) {
  const formRef = useRef<any>();
  const { message } = App.useApp();
  const [cookieSets, setCookieSets] = useState<CookieSetInfo[]>([]);
  const [cookieJson, setCookieJson] = useState('');

  const loadCookieSets = useCallback(() => {
    fetch('/api/cookies')
      .then((r) => (r.ok ? r.json() : []))
      .then(setCookieSets)
      .catch(() => setCookieSets([]));
  }, []);

  // 槽第一次渲染表单时 open 已经为 true，因此直接订阅打开状态。
  useEffect(() => {
    if (open) loadCookieSets();
  }, [open, loadCookieSets]);

  const importCookies = async () => {
    if (!cookieJson.trim()) return;
    try {
      const arr = JSON.parse(cookieJson);
      if (!Array.isArray(arr)) throw new Error('不是 JSON 数组');
      const label = `导入 ${new Date().toLocaleTimeString()}`;
      const r = await apiFetch('/api/cookies', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label, cookies: arr }),
      }); // 属主报障：原裸 fetch 未带 X-Admin-Token→403
      const b = await r.json();
      if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
      message.success(`已导入 ${b.cookie_count} 条 cookie（${b.active} 条有效）`);
      setCookieJson('');
      loadCookieSets();
    } catch (e) {
      const err = e as Error & { needAdminToken?: boolean };
      if (err.needAdminToken) message.error('导入失败：这一步要管理员来做。点侧栏底部自己的名字，输入管理员口令后再试');
      else message.error(`导入失败：请粘贴 Cookie-Editor 导出的 JSON 数组——${err.message}`);
    }
  };

  const copyInitial = copySource ? copyWorkbenchInitial(copySource) : null;

  return (
    <ModalForm
      key={initial ? `edit-${initial.id}` : copySource ? `copy-${copySource.id}-${copySource.name}` : 'create'}
      title={initial ? `编辑工作台：${initial.name}` : copySource ? `复制工作台：${copySource.name}` : '新增工作台'}
      width={560}
      open={open}
      onOpenChange={(v) => { if (!v) onClose(); }}
      formRef={formRef}
      modalProps={{ destroyOnClose: true, maskClosable: false }}
      initialValues={
        initial
          ? {
              ...initial,
              authType: initial.auth?.type ?? 'none',
              authValue: initial.auth?.value ?? '',
              access: initial.access ?? 'all',
              access_logins: (initial.access_logins ?? []).map(loginShown),
            }
          : copyInitial ?? {
              name: '',
              url: '',
              type: 'web',
              icon: '',
              category: '',
              tags: [],
              health_path: '',
              enabled: true,
              sort: 0,
              description: '',
              authType: 'none',
              authValue: '',
              access: 'auto',
              access_logins: [],
            }
      }
      onFinish={async (values) => {
        try {
          const { authType, authValue, _cookieImport, access, access_logins, ...payload } = values;
          // 访问范围：新建选「自动」时不发，由服务端按凭据判定；编辑时只有真改了才发（原样回传 all 会被当成显式选择，抵消加凭据时的自动收紧）
          const logins = (access_logins ?? []).map((s: string) => String(s).trim()).filter(Boolean);
          const sameLogins = JSON.stringify([...logins].sort()) === JSON.stringify([...(initial?.access_logins ?? []).map(loginShown)].sort());
          const changed = initial ? access !== (initial.access ?? 'all') || (access === 'listed' && !sameLogins) : access !== 'auto';
          if (changed && access !== 'auto') {
            (payload as Record<string, unknown>).access = access;
            if (access === 'listed') (payload as Record<string, unknown>).access_logins = logins;
          }
          // 凭据注入：none → 清除；bearer/basic → 组装 auth（服务端经 /go/ 门户注入 Authorization 头）
          (payload as Record<string, unknown>).auth =
            authType === 'bearer' || authType === 'basic' ? { type: authType, value: authValue } : null;
          // cookie_set_id：undefined/'' → 0 取消挂接；数字 → 挂接
          (payload as Record<string, unknown>).cookie_set_id = Number(values.cookie_set_id) || 0;
          if (initial) await api.updateWorkbench(initial.id, payload);
          else await api.createWorkbench(payload);
          onSaved();
          return true;
        } catch (e) {
          message.error(`保存失败：${(e as Error).message}`);
          return false;
        }
      }}
      submitter={{ searchConfig: { submitText: initial ? '保存' : '创建', resetText: '取消' } }}
    >
      <ProFormText
        name="name"
        label="名称"
        rules={[{ required: true, message: '请输入名称' }, { max: 40, message: '最长 40 字' }]}
        placeholder="例如：本地 Ollama 服务"
      />
      <ProFormText
        name="url"
        label="服务地址"
        rules={[
          { required: true, message: '请输入服务地址' },
          { pattern: /^https?:\/\/.+/, message: '必须以 http:// 或 https:// 开头' },
        ]}
        placeholder="http://127.0.0.1:7860"
      />
      <ProFormSelect
        name="type"
        label="类型"
        showSearch
        options={types.map((t) => ({
          value: t.key,
          label: `${t.icon ? `${t.icon} ` : ''}${t.name}（${t.key}）`,
        }))}
        extra="类型的探测语义决定健康检查方式（见类型管理）"
        fieldProps={{
          onChange: (key: string) => {
            const t = types.find((x) => x.key === key);
            const cur: string = formRef.current?.getFieldValue('url') ?? '';
            if (t?.default_port && (!cur || /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(cur))) {
              formRef.current?.setFieldValue('url', `http://127.0.0.1:${t.default_port}`);
            }
          },
        }}
      />
      <ProFormText name="icon" label="图标" width="xs" placeholder="🤖（可空）" />
      <ProFormText name="category" label="分类" placeholder="例如：AI / 数据 / 运维（可空）" />
      <ProFormSelect name="tags" label="标签" fieldProps={{ mode: 'tags', tokenSeparators: [',', ' '] }} placeholder="回车添加，可多个" />
      <ProFormText
        name="health_path"
        label="探测路径"
        placeholder="留空 = 使用类型默认探测路径"
        extra="支持完整 URL 或相对路径，覆盖类型默认值"
      />
      <ProFormSwitch name="enabled" label="启用" />
      <ProFormDigit name="sort" label="排序" width="xs" min={0} extra="小的靠前" />
      <ProFormSelect
        name="authType"
        label="凭据注入"
        options={[
          { value: 'none', label: '无' },
          { value: 'bearer', label: 'Bearer Token' },
          { value: 'basic', label: 'Basic（用户名:密码）' },
        ]}
        extra="经统一门户 /go/ 访问时自动携带 Authorization 头，token 不必再拼进地址（token-in-url 会泄漏进上游日志）"
      />
      <ProFormText
        name="authValue"
        label="凭据值"
        width="md"
        placeholder="Bearer 填 token；Basic 填 用户名:密码"
        fieldProps={{ autoComplete: 'off' }}
      />
      <ProFormSelect
        name="cookie_set_id"
        label="Cookie 集"
        allowClear
        options={cookieSets.map((c) => ({
          value: c.id,
          label: c.all_expired ? `${c.label}（${c.cookie_count} 条·已全过期）` :
            c.soonest_exp_days !== null && c.soonest_exp_days <= 7 ? `${c.label}（${c.active}/${c.cookie_count} 条·剩 ${c.soonest_exp_days} 天）` :
            `${c.label}（${c.active}/${c.cookie_count} 条有效）`,
        }))}
        extra="选择后经 /go/ 门户访问时自动注入该 cookie 集（按目标域匹配+未过期过滤）；不选 = 浏览器透传"
        fieldProps={{ placeholder: '不挂接 cookie（浏览器透传）' }}
      />
      <div className="wm-mb-1">
        <Typography.Text className="wm-text-body">快速导入 Cookie</Typography.Text>
        <Typography.Paragraph type="secondary" className="wm-caption wm-mb-1">
          粘贴 Cookie-Editor / EditThisCookie 导出的 JSON 数组，点导入即可建池
        </Typography.Paragraph>
        <textarea
          className="wm-mono wm-input wm-w-full wm-cookie-textarea"
          placeholder='[{"name":"session","value":"...","domain":"..."}]'
          value={cookieJson}
          onChange={(e) => setCookieJson(e.target.value)}
        />
      </div>
      <Button size="small" onClick={importCookies} disabled={!cookieJson.trim()} className="wm-mb-4">
        导入为 Cookie 集
      </Button>
      <ProFormSelect
        name="access"
        label="谁能打开"
        options={[
          ...(initial ? [] : [{ value: 'auto', label: '自动：带凭据时仅管理员，否则登录即可' }]),
          { value: 'all', label: '登录即可' },
          { value: 'admin', label: '仅管理员' },
          { value: 'listed', label: '管理员和指定的人' },
        ]}
        extra="经门户 /go/ 打开时生效；门户会把上面的凭据、Cookie 集和地址里的 token 带给每个能打开它的人"
      />
      <ProFormDependency name={['access']}>
        {({ access }) =>
          access === 'listed' ? (
            <ProFormSelect
              name="access_logins"
              label="指定的人（站内账号名）"
              extra="填站内账号名，回车添加。以「odoo:」开头的是 Odoo 下线前的历史登录名，只能保留或删掉，不能新加"
              fieldProps={{ mode: 'tags', tokenSeparators: [',', ' '] }}
              rules={[{ required: true, type: 'array', min: 1, message: '至少填一个登录名' }]}
              placeholder="回车添加，可多个"
            />
          ) : null
        }
      </ProFormDependency>
      {/* #1287：建台必须写用途（新建/复制必填，复制不沿用原台用途；编辑沿用原值、不强制回填）；支持 Markdown，详情页渲染 */}
      <ProFormTextArea
        name="description"
        label="用途（说明）"
        placeholder="写用途：给谁、解决什么问题；数据来源；谁维护、多久更新一次（建台必填，支持 Markdown）"
        rules={purposeRules(Boolean(initial))}
        extra={copySource && !initial ? COPY_PURPOSE_EXTRA : undefined}
      />
    </ModalForm>
  );
}
