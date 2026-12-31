/**
 * 市场属主往别的电脑上开着的会话窗口里送话时，报给那台的「哪个浏览器」：一个编号，一句他认得出的名字。
 * 那台头一次见到一个编号，会在自己的屏幕上问一次让不让它说话：公司里几个人共用的浏览器也登录着他的账号，光看登录分不出是不是他本人。
 *
 * 编号等于一把钥匙。它随机生成，放在只有服务端读得到的 cookie 里，只随说话那一个接口带回来，页面、应答、日志里都不写。
 * 交给节点的是按人另算的一个：同一个浏览器换了人登录，那台要重新问；拿到节点手上的那个，也推不回 cookie 里的。
 */
import { createHash, randomBytes } from 'node:crypto';
import type express from 'express';
import { clientIp } from './login-gate.ts';
import { overHttps } from './session-policy.ts';

const COOKIE = 'wm_browser', PATH = '/api/node-sessions';
/** 浏览器最多留这么久。每说一次往后顺延 */
const KEEP_MS = 400 * 86_400_000;

/** 从上往下认：Edge、Opera 的标识里也写着 Chrome，Chrome 的里也写着 Safari。只写这里有的几个字，不照抄浏览器自报的 */
const BRANDS: readonly (readonly [RegExp, string])[] = [[/\bEdg(?:A|iOS)?\//, 'Edge'], [/\bOPR\//, 'Opera'], [/\b(?:Firefox|FxiOS)\//, 'Firefox'], [/(?:Chrome|CriOS)\//, 'Chrome'], [/\bSafari\//, 'Safari']];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [[/\bWindows\b/, 'Windows'], [/\b(?:iPhone|iPad)\b/, 'iOS'], [/\bAndroid\b/, 'Android'], [/\bMac OS X\b/, 'Mac'], [/\bLinux\b/, 'Linux']];
const known = (list: typeof BRANDS, text: string): string[] => list.filter(([re]) => re.test(text)).slice(0, 1).map(([, name]) => name);

const keptKey = (req: express.Request): string | undefined => String(req.headers.cookie ?? '').split(';').map((x) => x.trim()).filter((x) => x.startsWith(COOKIE + '=')).map((x) => x.slice(COOKIE.length + 1)).find((x) => /^[A-Za-z0-9_-]{43}$/.test(x));
const idOf = (principal: string, key: string): string => createHash('sha256').update(`${principal}\n${key}`).digest('base64url');
/** 已经有编号的浏览器是哪一个；没有的不给新的。清单、读页照它认「这句是不是从这里说的」 */
export const knownBrowser = (req: express.Request, principal: string): string | undefined => { const key = keptKey(req); return key && idOf(principal, key); };

/** 这个浏览器的编号和名字；还没有编号的现在给一个。只在核过是市场属主本人之后叫 */
export function ownerBrowser(req: express.Request, res: express.Response, principal: string): { id: string; name: string } {
  const key = keptKey(req) ?? randomBytes(32).toString('base64url'), agent = String(req.headers['user-agent'] ?? '');
  res.cookie(COOKIE, key, { httpOnly: true, sameSite: 'strict', path: PATH, secure: overHttps(req), maxAge: KEEP_MS });
  return {
    id: idOf(principal, key),
    name: [...(known(BRANDS, agent).length ? known(BRANDS, agent) : ['浏览器']), ...known(SYSTEMS, agent), clientIp(req)].filter(Boolean).join(' · ').slice(0, 80),
  };
}
