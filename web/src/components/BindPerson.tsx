/** 外部账号对到哪个人：从名单里点；名单里没有这个人就勾「新建」，标识按账号名填好、可以改（属主 2026-12-24 的 OA 规范：打字换成选择）。
 *  交出去的是主体标识（user:<名>），没选好就是空的 */
import { useEffect, useState } from 'react';
import { Checkbox, Flex, Input, Select } from 'antd';
import { getAccessPrincipals } from '../api';
import { newPersonId, personOptions } from '../access-view';

export default function BindPerson({ account, create, disabled, onCreate, onChange }: {
  /** 来源:标识，新建时拿它起名 */
  account: string;
  create: boolean;
  disabled: boolean;
  onCreate: (on: boolean) => void;
  onChange: (principal: string) => void;
}) {
  const [people, setPeople] = useState<{ value: string; label: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [who, setWho] = useState<string>();
  const [name, setName] = useState(() => newPersonId(account));
  useEffect(() => {
    let live = true;
    void getAccessPrincipals().then((r) => { if (live) { setPeople(personOptions(r.status === 200 ? r.body : null)); setFailed(r.status !== 200); } });
    return () => { live = false; };
  }, []);
  const put = (on: boolean, picked: string | undefined, id: string) => onChange(on ? (id.trim() && `user:${id.trim()}`) : picked ?? '');
  return <Flex vertical gap={8} align="flex-start">
    {create
      ? <Input addonBefore="新的人，标识" value={name} disabled={disabled} maxLength={150} placeholder="小写字母、数字，比如 zhang.san" data-testid="decision-bind-name"
        onChange={(e) => { setName(e.target.value); put(true, who, e.target.value); }} />
      : <Select showSearch optionFilterProp="label" className="wm-w-full" placeholder={failed ? '名单这次没读到，收起来再点一次' : '选一个人'} loading={!people} disabled={disabled} value={who} options={people ?? []}
        notFoundContent={failed ? '名单这次没读到' : '没有可选的人'} data-testid="decision-bind-person" onChange={(v: string) => { setWho(v); put(false, v, name); }} />}
    <Checkbox checked={create} disabled={disabled} onChange={(e) => { onCreate(e.target.checked); put(e.target.checked, who, name); }} data-testid="decision-bind-create">名单里没有这个人，新建一个</Checkbox>
  </Flex>;
}
