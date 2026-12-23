/** 整页的兜底。页面自己的代码抛了错，React 会把没有兜底的整棵树卸掉：主区和侧栏一起没了，人看到一片白，也去不了别的页。
 *  有了它，侧栏照常在，主区写明这一页显示不出来、能做什么；换一页就恢复，「再试一次」把这一页重新打开、重新取数。
 *  不给 at 的包在最外层，管外壳自己出错：那时没有侧栏可点，只能刷新。
 *  一页里的一小块用 SectionBoundary，坏一块不连累别的。 */
import { Component, type ReactNode } from 'react';
import { Button, Result, Typography } from 'antd';
import { Link } from 'react-router-dom';

type Props = { /** 现在的地址（带筛选）：变了就不再停在原来的错上 */ at?: string; children: ReactNode };
type State = { error: Error | null; at?: string };

export default class PageBoundary extends Component<Props, State> {
  state: State = { error: null, at: this.props.at };
  static getDerivedStateFromError(error: Error): Partial<State> { return { error }; }
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null { return props.at === state.at ? null : { at: props.at, error: null }; }
  componentDidCatch(error: Error) { console.error(`[${this.props.at ?? '外壳'}] 显示出错`, error); }
  render() {
    const { error } = this.state, page = this.props.at !== undefined, path = window.location.pathname;
    if (!error) return this.props.children;
    return (
      <div data-testid="page-error">
        <Result status="warning" title={page ? '这一页显示不出来' : '页面显示不出来'}
          subTitle={<>{page ? '别的页照常能用。先点「再试一次」' : '先刷新一下'}；还是这样，把下面这句发给管理员。
            <Typography.Paragraph code copyable data-testid="page-error-detail">{`${path} ${error.message}`}</Typography.Paragraph></>}
          extra={page
            ? [<Button key="again" type="primary" onClick={() => this.setState({ error: null })} data-testid="page-error-again">再试一次</Button>,
              path !== '/' && <Link key="home" to="/"><Button data-testid="page-error-home">返回全景</Button></Link>]
            : <Button type="primary" onClick={() => window.location.reload()} data-testid="page-error-reload">刷新</Button>} />
      </div>
    );
  }
}
