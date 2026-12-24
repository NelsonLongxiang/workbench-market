/** 顶栏右边的管理动作：收进一个「管理」，单击打开，一行一件，看台的人眼前只剩要用的。只有一件时不收，直接放按钮 */
import { Link } from 'react-router-dom';
import { Button, Dropdown } from 'antd';
import { DownOutlined } from '@ant-design/icons';

export interface BarAction { key: string; label: string; testId: string; to?: string; onClick?: () => void; disabled?: boolean }

export default function BarMenu({ actions }: { actions: BarAction[] }) {
  if (!actions.length) return null;
  if (actions.length === 1) {
    const a = actions[0];
    const button = <Button type="text" size="small" onClick={a.onClick} disabled={a.disabled} data-testid={a.to ? undefined : a.testId}>{a.label}</Button>;
    return a.to ? <Link to={a.to} data-testid={a.testId}>{button}</Link> : button;
  }
  return <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: actions.map((a) => ({
    key: a.key, disabled: a.disabled, onClick: a.onClick,
    label: a.to ? <Link to={a.to} data-testid={a.testId}>{a.label}</Link> : <span data-testid={a.testId}>{a.label}</span>,
  })) }}>
    <Button type="text" size="small" data-testid="bar-manage">管理 <DownOutlined /></Button>
  </Dropdown>;
}
