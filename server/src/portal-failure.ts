/**
 * 连不上台时怎么说（portal.ts 用）：按错误码给状态码和一句人话。纯函数，不引任何服务，测试直接加载。
 * 页面和 JSON 里都不带登记的地址、端口和上游的报错原文（地址里可能带令牌）。
 */
const WHY: Record<string, string> = {
  ECONNREFUSED: '那边没有程序在听，多半是台没在运行',
  ETIMEDOUT: '等了很久没有应答',
  EHOSTUNREACH: '那台机器连不上',
  ENETUNREACH: '那台机器连不上',
  ENOTFOUND: '登记的地址找不到',
  EAI_AGAIN: '登记的地址暂时查不到',
  ECONNRESET: '连上又断开了',
  EOUTBOUNDOFF: '这是预发实例，对外已断开',
};
const GATEWAY_TIMEOUT = new Set(['ECONNRESET', 'ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);

/** 状态码和代理库缺省的一样，另把「机器连不上」「地址暂时查不到」也算 504（原来是 500，像是市场自己出了错）。认不出的错误码 why 是 null，不编原因 */
export function unreachable(code: string): { status: number; why: string | null } {
  const status = /HPE_INVALID/.test(code) ? 502 : /HPM_ERR_INVALID_MULTIPART_/.test(code) ? 400 : GATEWAY_TIMEOUT.has(code) ? 504 : 500;
  return { status, why: Object.hasOwn(WHY, code) ? WHY[code] : null };
}
