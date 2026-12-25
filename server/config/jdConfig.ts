import {z} from 'zod';

export const JdPromotionModeSchema = z.enum(['social', 'common']);

export const JdConfigSchema = z.object({
  appKey: z.string().min(1, 'appKey 必填'),
  appSecret: z.string().min(1, 'appSecret 必填'),
  /** 默认 social：jd.union.open.promotion.bysubunionid.get（导购/PWA 媒体） */
  promotionMode: JdPromotionModeSchema.default('social'),
  /** social 模式场景 ID，默认 2（单品链接/主站商品 ID）；1 仅联盟商品 ID/链接 */
  sceneId: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === null || v === '') return 2;
      const n = typeof v === 'number' ? v : Number(v);
      return n === 1 || n === 2 ? n : 2;
    }),
  /**
   * common 模式必填：网站/APP 站点 ID（jd.union.open.promotion.common.get）。
   * social 模式不需要 ICP 网站站点。
   */
  siteId: z.string().min(1).optional(),
  positionId: z.string().regex(/^\d+$/).optional(),
});

export type JdConfig = z.infer<typeof JdConfigSchema>;
export type JdPromotionMode = z.infer<typeof JdPromotionModeSchema>;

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

export function getPromotionMode(config: JdConfig): JdPromotionMode {
  return config.promotionMode ?? 'social';
}

export function getSceneId(config: JdConfig): 1 | 2 {
  const id = config.sceneId ?? 2;
  return id === 1 ? 1 : 2;
}

export function isJdConfigured(config: JdConfig | null): boolean {
  if (!config?.appKey || !config.appSecret) return false;
  if (getPromotionMode(config) === 'common') {
    return Boolean(config.siteId);
  }
  return true;
}