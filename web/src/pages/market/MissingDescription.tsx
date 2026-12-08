/** #1288：缺台说明的两种呈现。属主 2026-12-06 裁定：新建仍放行，列表与详情标黄提示、不阻断；新建必填随 #1287。
 *  这里单独成文件是为了能被 react-dom/server 直接渲染出断言（列表版与详情版各一份，不依赖浏览器）。 */
import { Alert, Button } from 'antd'
import { MISSING_DESCRIPTION_HINT, NO_DESCRIPTION } from '../../market-view'

/** 列表卡片里的那一行：警告色「待补说明」+ 四件事，样式在 index.css 的 .wm-mkt-desc-warn */
export function MissingDescriptionCard() {
  return (
    <div className="wm-mkt-desc wm-mkt-desc-none" data-testid="mkt-desc-missing">
      <span className="wm-mkt-desc-warn">{NO_DESCRIPTION}</span>　{MISSING_DESCRIPTION_HINT}
    </div>
  )
}

/** 详情页的提示：warning Alert，写清缺什么、怎么补、为什么重要；#1287：有编辑权（传入 onFill）时在右侧给「补写用途」入口，无权不显按钮 */
export function MissingDescriptionAlert({ onFill }: { onFill?: () => void } = {}) {
  return (
    <Alert
      type="warning" showIcon data-testid="wbd-desc"
      message={<span>{NO_DESCRIPTION}：{MISSING_DESCRIPTION_HINT}</span>}
      description="新建时不拦，但接手的人没有这四句就只能猜口径。补写用工作台编辑或 workbench_update 的 description。"
      action={onFill ? <Button size="small" type="primary" onClick={onFill} data-testid="wbd-fill-purpose">补写用途</Button> : undefined}
    />
  )
}