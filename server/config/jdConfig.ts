import {z} from 'zod';

export const JdConfigSchema = z.object({
  appKey: z.string().min(1, 'appKey 必填'),
  appSecret: z.string().min(1, 'appSecret 必填'),
  /**
   * 京东联盟「网站管理 / APP 管理」中的站点 ID。
   * jd.union.open.promotion.common.get 的 promotionCodeReq.siteId 为官方必填（宙斯 / 联盟开放平台文档）。
   */
  siteId: z.string().min(1, 'siteId 必填').optional(),
  /** 可选推广位；未配置时不传 positionId */
  positionId: z.string().regex(/^\d+$/).optional(),
});

export type JdConfig = z.infer<typeof JdConfigSchema>;

export function parseJdConfig(raw: string | undefined): JdConfig | null {
  if (!raw?.trim()) return null;
  try {
    const json = JSON.parse(raw) as unknown;
    const parsed = JdConfigSchema.safeParse(json);
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function isJdConfigured(config: JdConfig | null): boolean {
  if (!config?.appKey || !config.appSecret) return false;
  return Boolean(config.siteId);
}