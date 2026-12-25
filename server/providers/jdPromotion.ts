import type {ConvertErrorCode} from '../../src/shared/contracts.ts';

export const JD_METHOD_BYSUBUNIONID = 'jd.union.open.promotion.bysubunionid.get';
export const JD_METHOD_COMMON = 'jd.union.open.promotion.common.get';

const BYSUBUNION_WRAPPER = 'jd_union_open_promotion_bysubunionid_get_responce';
const COMMON_WRAPPER = 'jd_union_open_promotion_common_get_responce';

export type JdPromotionApiFailure = {
  ok: false;
  code: ConvertErrorCode;
  message: string;
  nextStep: string;
  retryableSceneFallback?: boolean;
};

export function isJdRetailProductPageUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return /(^|\.)item\.(m\.)?jd\.com$/i.test(u.hostname) || /\/\d{5,16}\.html/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function extractPromotionWrapper(
  payload: Record<string, unknown>,
  method: string
): string | null {
  const key = method === JD_METHOD_BYSUBUNIONID ? BYSUBUNION_WRAPPER : COMMON_WRAPPER;
  const wrapper = payload[key] as {getResult?: string} | undefined;
  return wrapper?.getResult ?? null;
}

type JdInnerResult = {
  code?: number;
  message?: string;
  data?: {clickURL?: string; shortURL?: string; jCommand?: string};
};

export function parseJdPromotionInner(getResult: string): JdInnerResult | null {
  try {
    return JSON.parse(getResult) as JdInnerResult;
  } catch {
    return null;
  }
}

export function pickClickUrl(data: JdInnerResult['data']): string | null {
  if (!data) return null;
  if (data.clickURL?.trim()) return data.clickURL.trim();
  return null;
}

function permissionEmailDraft(apiMethod: string, bizCode?: number): string {
  const permLine =
    apiMethod === JD_METHOD_BYSUBUNIONID
      ? '申请开通「社交媒体获取推广链接接口」jd.union.open.promotion.bysubunionid.get（含导购/PWA 媒体场景 sceneId 权限，如需 subUnionId 再单独说明用途）。'
      : '申请开通 jd.union.open.promotion.common.get（网站/APP 站点推广）。';
  return [
    '主题：京东联盟开放平台 — 导购/PWA 媒体转链接口权限申请',
    '',
    '您好，',
    '',
    `我方应用为自用导购工具（PWA），联盟媒体类型为导购/私域，不使用需 ICP 网站备案的站点推广方案。`,
    `现调用 ${apiMethod} 返回权限或场景相关错误${bizCode ? `（业务码 ${bizCode}）` : ''}，`,
    `请协助：${permLine}`,
    '',
    'AppKey：（请勿在邮件中明文抄送 Secret，可说明已报备的 AppKey 尾号）',
    '使用场景：个人/自有流量导购转链，无第三方付费转链，归因以联盟订单查询为准。',
    '',
    '谢谢。',
  ].join('\n');
}

export function mapJdPromotionBusinessError(
  apiMethod: string,
  parsed: JdInnerResult
): JdPromotionApiFailure {
  const code = parsed.code;
  const msg = parsed.message || '京东联盟返回业务错误';
  const full = `${msg} (code: ${code ?? 'unknown'})`;

  const isPermission =
    code === 403 ||
    code === 2001602 ||
    code === 2001603 ||
    code === 2001706 ||
    msg.includes('权限') ||
    msg.includes('无访问') ||
    msg.includes('协议');

  const isMediaConfig =
    code === 2001701 ||
    code === 2001707 ||
    code === 2001212 ||
    code === 2001214 ||
    code === 2001217 ||
    msg.includes('siteId') ||
    msg.includes('sceneId') ||
    msg.includes('媒体');

  const isNotPromotable =
    code === 2001901 ||
    code === 2001104 ||
    code === 2001905 ||
    code === 2001906 ||
    msg.includes('不在推广') ||
    msg.includes('非联盟') ||
    msg.includes('无推广');

  const isMaterial =
    code === 2001101 ||
    code === 2001102 ||
    code === 2001703 ||
    msg.includes('链接格式') ||
    msg.includes('无法识别');

  if (isPermission) {
    return {
      ok: false,
      code: 'PROVIDER_PERMISSION_DENIED',
      message: full,
      nextStep: [
        `接口：${apiMethod}`,
        `业务码：${code ?? 'unknown'}`,
        '申请权限：京东联盟「社交媒体获取推广链接」bysubunionid.get（宙斯 API 组 531）；sceneId 枚举权限；如后续需要 subUnionId 再向 cps@jd.com 申请。',
        '--- 邮件草稿（可复制至 cps@jd.com / 联盟客服） ---',
        permissionEmailDraft(apiMethod, code),
      ].join('\n'),
      retryableSceneFallback: code === 2001706 || code === 2001707,
    };
  }

  if (isMediaConfig) {
    return {
      ok: false,
      code: 'UPSTREAM_FAILURE',
      message: full,
      nextStep:
        apiMethod === JD_METHOD_BYSUBUNIONID
          ? '请确认联盟媒体为导购/PWA 类型，sceneId 与 materialId 匹配；sceneId=1 仅支持联盟商品 ID/链接，勿将京东 SKU 当作联盟商品 ID。'
          : 'common 模式需网站/APP 类型 siteId；若不做 ICP 网站备案请改用 promotionMode=social。',
      retryableSceneFallback: code === 2001706 || code === 2001707,
    };
  }

  if (isMaterial) {
    return {
      ok: false,
      code: 'INVALID_MATERIAL',
      message: full,
      nextStep: '请使用可识别的京东商品详情页或联盟允许的推广物料链接。',
    };
  }

  if (isNotPromotable) {
    return {
      ok: false,
      code: 'NOT_PROMOTABLE',
      message: full,
      nextStep: '该物料可能未加入推广计划；接口成功仅表示可生成链接，计佣以联盟订单与结算规则为准。',
    };
  }

  return {
    ok: false,
    code: 'UPSTREAM_FAILURE',
    message: full,
    nextStep: '请稍后重试，或通过原商品链接访问（非推广链接，可能不计佣）。',
  };
}

export function innerResultToConvertFailure(
  apiMethod: string,
  parsed: JdInnerResult
): JdPromotionApiFailure {
  return mapJdPromotionBusinessError(apiMethod, parsed);
}