import { Button } from 'antd';
import type { MessageInstance } from 'antd/es/message/interface';

export const UNDO_KEY = 'undo-last';
/** 一点就办的事，办好以后这么说：话后面留一个「撤回」，点错了不用再从头找回来（属主 2026-12-24 的 OA 规范：误操作以后容易撤销）。
 *  只留最近这一次的：接着又办了一件，前一句连同它的「撤回」就让出来，免得点回更早的一份、把后来改的也冲掉。
 *  undo 只管改回去和说改回去没有；鼠标停在上面时不会自己收走 */
export function doneWithUndo(message: MessageInstance, text: string, undo: () => void | Promise<void>): void {
  void message.success({ key: UNDO_KEY, duration: 8, content: <span className="wm-undo">{text}<Button type="link" size="small" data-testid="undo-last" onClick={() => { message.destroy(UNDO_KEY); void undo(); }}>撤回</Button></span> });
}
