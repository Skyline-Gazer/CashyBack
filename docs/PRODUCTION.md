# CashyBack 生产环境（cashback.q9m3.com）

## 当前部署

| 项 | 值 |
|---|---|
| 正式访问地址 | https://cashback.q9m3.com |
| Worker 名称 | `cashyback` |
| D1 数据库 | `cashyback-db`（ID 见 `wrangler.jsonc`） |
| Cron | `*/30 * * * *`（京东订单增量同步） |
| 自定义域名 | `cashback.q9m3.com`（Workers Custom Domain，DNS 由 Cloudflare 托管） |

## 京东联盟凭据（Worker Secret）

**Secret 名称（必须与代码一致）：`JD_CONFIG`**

JSON 结构（单行 Secret 值）：

```json
{"appKey":"<App Key>","appSecret":"<App Secret>","promotionMode":"social","sceneId":2}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `appKey` | 是 | 联盟开放平台应用 Key |
| `appSecret` | 是 | 仅 Cloudflare Secret |
| `promotionMode` | 否 | 默认 `social`（导购/PWA，`bysubunionid.get`，无需 ICP 网站 siteId） |
| `sceneId` | 否 | 默认 `2` |
| `siteId` | `common` 时必填 | `promotionMode=common` 时使用 |
| `positionId` | 否 | 可选推广位 |

**安全注入（Owner 无需 Wrangler CLI）**

1. 打开 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **cashyback** → **Settings** → **Variables and Secrets**。
2. 在 **Secrets** 中 **Add** → Name：`JD_CONFIG` → 粘贴上述 JSON。
3. 保存后 Worker 会自动使用新版本；无需重新部署代码。

未配置时：站点与公开转链页可访问，`configured: false`；转链返回 `PROVIDER_NOT_CONFIGURED`；Cron 跳过京东同步。

## Cloudflare Access（管理后台）

生产环境 `ENVIRONMENT=production` 时，管理 API 默认要求 Access JWT（`CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`）。

推荐在 Zero Trust 为以下路径创建 **Self-hosted** 应用（同一应用可多 destination，共用 AUD）：

- `cashback.q9m3.com/admin`
- `cashback.q9m3.com/api/v1/admin`

将 AUD 与团队域写入 Worker **Variables**（非 Secret）：

- `CF_ACCESS_TEAM_DOMAIN` = `<team>.cloudflareaccess.com`
- `CF_ACCESS_AUD` = 应用 Audience 标签

公开路径（转链、静态页）不应纳入该 Access 应用，或在该应用上配置 **public path overrides**。

## 部署命令（维护者）

```bash
pnpm install
pnpm run build
pnpm db:migrate:remote
pnpm run deploy
```

## 免费额度注意

- Workers：保持单次 Cron/手动同步在既有 API 与 D1 写入预算内（见 `server/sync/jdSyncConstants.ts`）。
- D1：单库、迁移驱动 schema；避免大批量脚本写库。
- 勿开通 R2/KV/Hyperdrive 等本 MVP 未使用的付费或可计费组件。