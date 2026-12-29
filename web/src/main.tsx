import React, { type ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ConfigProvider, App as AntApp, theme as antd, type ThemeConfig } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import App from './App';
import PageBoundary from './components/PageBoundary';
import { installAdminTokenLeaveGuard } from './admin-token';
import { attentionChanged, clearShared, getAuthMe } from './api';
import { installIdentityWatch } from './identity-status';
import { installSessionWatch } from './session-watch';
import { useThemeMode, useTokens } from './theme';
import './tokens.css';
import './tokens-dark.css';
import './index.css';
import { FRAMED_SELF_TEXT, framedByMarket } from './embed-guard';
import { shellBoot } from './cordis-shell/boot-browser';

dayjs.locale('zh-cn');
installAdminTokenLeaveGuard(); // #292 M4
installIdentityWatch(attentionChanged); // #639：身份服务连不上时挂提示、自动重试，连上后页面重读
// 直接进入市场时，沿用启动检查的用户资料。换人或退出仍清共用缓存、重挂页面。
installSessionWatch(clearShared, /^\/market\/?$/.test(window.location.pathname) ? getAuthMe : undefined);

/** antd 的深色算法会把给它的主色、状态色再压暗一遍；这几样我们自己配好了，照原值用 */
const NIGHT: NonNullable<ThemeConfig['algorithm']> = [antd.darkAlgorithm, (seed, map) => ({ ...map!, colorPrimary: seed.colorPrimary, colorLink: seed.colorLink, colorSuccess: seed.colorSuccess, colorWarning: seed.colorWarning, colorError: seed.colorError, colorInfo: seed.colorInfo })];

/** antd 的主题跟着深浅换：两套取值名字一样（DESIGN.md 的 colors 和 dark.colors），名字映射只写这一份 */
function Themed({ children }: { children: ReactNode }) {
  const T = useTokens();
  const dark = useThemeMode() === 'dark';
  return (
    <ConfigProvider
      locale={zhCN}
      // 两个字的按钮不在字中间插空格（「核准」不写成「核 准」）：全站一处设，页面里不再逐个关
      button={{ autoInsertSpace: false }}
      theme={{
        // #315：取值来自 DESIGN.md（经 scripts/gen-design-tokens.mjs 生成），这里只做 antd 名字映射
        // 状态色三档（DESIGN.md「状态色分三档」）：主值（图标、边、实心按钮底）/ *-text（写字）/ *-bg（浅底）。
        // 原来漏了 warning，提醒黄落在 antd 默认的 #faad14 上；三档都映射过去，antd 自己推的浅底不用
        // 1.1.0 起取值跟 PM-OA 项目模板（属主 2026-12-19「整体风格和样式都需要跟模版保持一致」）：青绿主色、悬停加深，
        // 按钮与输入框 36 高、圆角 7，卡片与弹窗圆角 12，按钮 13px 加粗、无阴影；链接跟主色走（antd 默认链接色取 info，info 现在是待复核的蓝）
        ...(dark ? { algorithm: NIGHT } : {}),
        token: {
          colorPrimary: T.colors.primary,
          colorPrimaryHover: T.colors['primary-hover'],
          colorPrimaryActive: T.colors['primary-hover'],
          // 下拉、树、日历里选中的那一项：浅青绿，和选中的行一样；antd 自己从主色推的是一块灰绿，模板里没有
          controlItemBgActive: T.colors['primary-subtle'],
          controlItemBgActiveHover: T.colors['primary-subtle'],
          colorLink: T.colors.primary,
          colorLinkHover: T.colors['primary-hover'],
          colorLinkActive: T.colors['primary-hover'],
          colorText: T.colors.text,
          colorBorder: T.colors['border-strong'],
          colorBorderSecondary: T.colors.border,
          colorBgLayout: T.colors.page,
          colorBgContainer: T.colors.surface,
          // 下拉、气泡卡、日历：浮在卡片上面，深色里再亮一档，投影看不出来，外面多一道细边
          colorBgElevated: T.colors.raised,
          ...(dark ? { boxShadow: `0 0 0 1px ${T.colors['border-strong']}, ${T.elevation['3']}`, boxShadowSecondary: `0 0 0 1px ${T.colors['border-strong']}, ${T.elevation['2']}` } : {}),
          // 写在主色、状态色实心底上的字
          colorTextLightSolid: T.colors['on-primary'],
          colorSuccess: T.colors.success,
          colorSuccessText: T.colors['success-text'],
          colorSuccessBg: T.colors['success-bg'],
          colorWarning: T.colors.warning,
          colorWarningText: T.colors['warning-text'],
          colorWarningBg: T.colors['warning-bg'],
          colorError: T.colors.danger,
          colorErrorText: T.colors['danger-text'],
          colorErrorBg: T.colors['danger-bg'],
          colorInfo: T.colors.info,
          colorInfoBg: T.colors['info-bg'],
          colorTextSecondary: T.colors['text-secondary'],
          // antd 写说明、画图标用第三档，停用和占位用第四档；它自己推的是 45%、25% 的黑（白底 3.36:1、1.84:1），看不清。
          // 占位单独提到说明文字那档：筛选框里的「全部」、搜索框里的「在表里找」都是要人看的
          colorTextTertiary: T.colors['text-secondary'],
          colorTextQuaternary: T.colors['text-disabled'],
          colorTextPlaceholder: T.colors['text-secondary'],
          borderRadius: parseInt(T.rounded.md, 10),
          borderRadiusSM: parseInt(T.rounded.sm, 10),
          borderRadiusLG: parseInt(T.rounded.lg, 10),
          controlHeight: parseInt(T.components['button-primary'].height, 10),
          // 小号也不小于 32（属主 2026-12-24 的 OA 产品设计规范）；antd 自己推的是 27
          controlHeightSM: parseInt(T.components['button-small'].height, 10),
          fontFamily: T.typography['family-sans'],
          fontSize: parseInt(T.typography.body.fontSize, 10),
        },
        components: {
          // 状态标签（tag-success / tag-warning / tag-danger）：antd 的标签拿主值写字，琥珀色写字对比度不够（DESIGN.md：warning 不写字）；
          // 标签里改用 *-text 写字，底色照上面的 *-bg
          // 不分状态的灰标签照模板「全部」那档（1.3.0）：neutral 写字、neutral-bg 作底
          Tag: { colorSuccess: T.colors['success-text'], colorWarning: T.colors['warning-text'], colorError: T.colors['danger-text'], defaultBg: T.colors['neutral-bg'], defaultColor: T.colors.neutral },
          // 清单照模板（1.3.0）：表头浅灰底、次要色写字、表头之间不画竖线；行悬停浅灰；选中行浅青绿
          Table: { headerBg: T.colors['table-header-bg'], headerColor: T.colors['text-secondary'], headerSplitColor: 'transparent', rowHoverBg: T.colors['row-hover'], rowSelectedBg: T.colors['primary-subtle'], rowSelectedHoverBg: T.colors['primary-subtle'], colorTextDisabled: T.colors['text-secondary'] },
          // 卡片照模板的面板（1.3.0）：表头 52 高，标题 16px
          Card: { headerHeight: 52, headerFontSize: parseInt(T.typography.subtitle.fontSize, 10) },
          // 下拉箭头、日历图标、清除：告诉人这里点开能选，和说明文字一样深，不跟停用那档走
          Select: { colorTextQuaternary: T.colors['text-secondary'] },
          Input: { colorTextQuaternary: T.colors['text-secondary'] },
          // 弹窗、抽屉下面压着遮罩，和卡片同一档
          Modal: { colorBgElevated: T.colors.surface },
          Drawer: { colorBgElevated: T.colors.surface },
          // 勾选框里的勾、单选里的点
          Checkbox: { colorWhite: T.colors['on-primary'] },
          Radio: { colorWhite: T.colors['on-primary'] },
          // 深色里的提示、看大图时的按钮：底是深的，字用正文色
          ...(dark ? { Tooltip: { colorBgSpotlight: T.colors.raised, colorTextLightSolid: T.colors.text }, Image: { colorTextLightSolid: T.colors.text } } : {}),
          // 开关关着时的底色，移上去再深一点
          Switch: { handleBg: T.colors.surface, colorTextQuaternary: T.colors['text-secondary'], colorTextTertiary: T.colors.neutral },
          // 选几点的那几列，一格也不小于 32
          DatePicker: { timeCellHeight: parseInt(T.components['button-small'].height, 10), colorTextQuaternary: T.colors['text-secondary'] },
          // 按钮照模板：13px 加粗、不带投影
          Button: { contentFontSize: parseInt(T.typography.control.fontSize, 10), fontWeight: T.typography.control.fontWeight, primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none' },
        },
      }}
    >
      <AntApp>
        {children}
      </AntApp>
    </ConfigProvider>
  );
}

// 被市场自己嵌在框里（台的地址落回了市场的页面）：不起整个市场，只写一句（embed-guard.ts 的第二层防护）
if (framedByMarket(window as unknown as Parameters<typeof framedByMarket>[0])) {
  ReactDOM.createRoot(document.getElementById('root')!).render(<div className="wm-framed-self" data-testid="framed-self">{FRAMED_SELF_TEXT}</div>);
} else {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <BrowserRouter>
        <Themed><PageBoundary><App /></PageBoundary></Themed>
      </BrowserRouter>
    </React.StrictMode>
  );
  // #1108 U3b：首屏不等外壳自检；排到下一个任务里跑，通过了由 Cordis 根接手首屏宿主里的贡献。
  // 开发服务器没有构建清单，不跑。被框进来的拒绝页（上面那一支）也不跑。
  if (!import.meta.hot) window.setTimeout(() => { void shellBoot.start(); }, 0);
}
