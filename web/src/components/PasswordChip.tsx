/**
 * 用户卡里的「改密码」（站内账号，docs/local-accounts.md）：/api/auth/me 说这个人有站内账号（local_account）才出现。
 * 弹框填原密码、新密码、再输一次，页面先按服务端同样的规则核一遍（access-view.ts 的 passwordFormProblem），
 * 再交 POST /api/local-accounts/_self/password。改好之后这个账号的会话全部注销，回登录页用新密码再登。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal } from 'antd';
import { KeyOutlined } from '@ant-design/icons';
import { changeOwnPassword, getAuthMe } from '../api';
import { accountActionProblem, hasLocalAccount, localUsernameOf, passwordFormProblem } from '../access-view';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

type PasswordParams = { username: string | null };

export default function PasswordChip() {
  const [me, setMe] = useState<unknown>(null);
  const { show } = useDialog<PasswordParams>('password-change');

  useEffect(() => {
    let live = true;
    void getAuthMe().then((j) => { if (live) setMe(j); });
    return () => { live = false; };
  }, []);
  if (!hasLocalAccount(me)) return null;

  // 站内用户名用于预检，可能与登录标识不同。
  return <Button size="small" type="link" icon={<KeyOutlined />} data-testid="pw-open"
    onClick={() => show({ username: localUsernameOf(me) })}>改密码</Button>;
}

export function PasswordDialog({ state, dialog }: {
  state: DialogState<PasswordParams>;
  dialog: RegisteredDialog<PasswordParams>;
}) {
  if (!state.open || !state.params) return null;
  return <PasswordForm username={state.params.username} onClose={dialog.close} />;
}

function PasswordForm({ username, onClose }: PasswordParams & { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form) return;
    // React can mirror the live password into the serializable value attribute.
    // Scrub that attribute after commits and after Ant Design updates its inputs.
    const scrub = () => {
      for (const input of form.querySelectorAll('input[value]')) input.removeAttribute('value');
    };
    scrub();
    const observer = new MutationObserver(scrub);
    observer.observe(form, { subtree: true, attributes: true, attributeFilter: ['value'] });
    return () => observer.disconnect();
  }, [current, next, confirm, done]);
  const problem = passwordFormProblem(current, next, confirm, username);
  const reset = () => { setCurrent(''); setNext(''); setConfirm(''); setErr(null); };
  const submit = async () => {
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr(null);
    const r = await changeOwnPassword(current, next);
    setBusy(false);
    const p = accountActionProblem(r);
    if (p) { setErr(p); return; }
    reset(); setDone(true);
  };
  const relogin = () => window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);

  return (
    <Modal open title="改密码" destroyOnClose data-testid="pw-modal"
      onCancel={done ? relogin : onClose}
      footer={done
        ? <Button type="primary" data-testid="pw-relogin" onClick={relogin}>去登录</Button>
        : [<Button key="c" onClick={onClose}>算了</Button>,
          <Button key="ok" type="primary" loading={busy} disabled={!!problem} data-testid="pw-submit" onClick={submit}>改好</Button>]}>
      {done ? (
        <Alert type="success" showIcon data-testid="pw-done" message="密码改好了" description="为了安全，这个账号所有已登录的地方都已退出。请用新密码重新登录。" />
      ) : (
        <form ref={formRef} className="wm-pw-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <label htmlFor="pw-current">原密码</label>
          <Input.Password id="pw-current" data-testid="pw-current" autoComplete="current-password" value={current} maxLength={512} onChange={(e) => setCurrent(e.target.value)} />
          <label htmlFor="pw-next">新密码</label>
          <Input.Password id="pw-next" data-testid="pw-next" autoComplete="new-password" value={next} maxLength={512} onChange={(e) => setNext(e.target.value)} />
          <label htmlFor="pw-confirm">再输一次</label>
          <Input.Password id="pw-confirm" data-testid="pw-confirm" autoComplete="new-password" value={confirm} maxLength={512} onChange={(e) => setConfirm(e.target.value)} />
          <p className="wm-pw-hint">至少 10 位，不能和用户名一样。改好之后要重新登录。</p>
          {(err || (next && confirm && problem)) && <Alert type="warning" showIcon data-testid="pw-problem" message={err ?? problem} />}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      )}
    </Modal>
  );
}
