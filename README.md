# CashyBack

个人自用的 CPS 返佣聚合工具（Cloudflare Workers + D1 + React）。第一阶段支持京东联盟转链与订单同步。

## 架构

- **单 Worker**：Hono API + Workers Static Assets（Vite 构建产物）
- **单 D1**：转链记录、订单账本、同步状态
- **京东凭证**：一个 Secret `JD_CONFIG`（JSON）
- **管理后台**：Cloudflare Access（JWT 校验）

## 快速开始（本地）

```bash
pnpm install
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm dev
```

浏览器打开 Wrangler 提示的本地地址。本地管理后台在 `/admin` 使用 `.dev.vars` 中的 `LOCAL_DEV_ADMIN_SECRET`。

已部署生产实例见 [docs/PRODUCTION.md](docs/PRODUCTION.md)（`https://cashback.q9m3.com`）。

## 部署到 Cloudflare（Owner 操作）

1. Fork 本仓库并连接 **Workers Builds**（构建命令：`pnpm run build`，兼容日期见 `wrangler.jsonc`）。
2. 创建 D1 数据库并更新 `wrangler.jsonc` 中 `database_id`：
   ```bash
   wrangler d1 create cashyback-db
   ```
3. 执行远程迁移：`pnpm db:migrate:remote`
4. 设置京东 Secret：
   ```bash
   wrangler secret put JD_CONFIG
   ```
   示例 JSON：`{"appKey":"xxx","appSecret":"xxx","siteId":"1234567890"}`
5. 在 `wrangler.jsonc` 的 `vars` 中配置 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`，并为 `/admin`、`/admin/*`、`/api/v1/admin/*` 配置 **Cloudflare Access** 应用。
6. 部署：`pnpm deploy`（或由 CI 自动部署）

生产环境默认 `SANDBOX_ENABLED=false`（沙箱不暴露）。

## 脚本

| 命令 | 说明 |
|------|------|
| `pnpm install` | 安装依赖 |
| `pnpm dev` | 构建前端并用 Wrangler 本地运行 |
| `pnpm build` | 构建前端到 `dist/` |
| `pnpm check` | TypeScript 检查 |
| `pnpm test` | 契约与安全回归（本地 D1） |
| `pnpm db:migrate:local` | 本地 D1 迁移 |
| `pnpm db:migrate:remote` | 远程 D1 迁移 |
| `pnpm deploy` | 部署 Worker |

## 京东联盟最少配置

| 字段 | 必填 | 说明 |
|------|------|------|
| `appKey` | 是 | 京东联盟开放平台应用 Key |
| `appSecret` | 是 | 应用 Secret（仅 Worker Secret，不入库/不入前端） |
| `promotionMode` | 否 | 默认 `social`（导购/PWA，`bysubunionid.get`）；`common` 为网站/APP `common.get` |
| `sceneId` | 否 | social 模式默认 `2`（单品链接）；`1` 仅联盟商品 ID/链接，**勿把 SKU 当联盟商品 ID** |
| `siteId` | common 必填 | 仅 `promotionMode=common` 时需要网站/APP 站点 ID |
| `positionId` | 否 | 可选推广位 ID |

- **网关**：`https://api.jd.com/routerjson`
- **签名**：系统参数 MD5（`sign_method=md5`），参数名 `360buy_param_json`
- **转链（默认）**：`jd.union.open.promotion.bysubunionid.get` — `materialId` + `chainType=1` + `sceneId`；优先使用返回 **clickURL**
- **转链（兼容）**：`jd.union.open.promotion.common.get`（需 `promotionMode=common` + `siteId`）
- **订单行查询**：`jd.union.open.order.row.query`（按更新时间增量、`pageIndex` 分页）
- 接口返回推广链接 **不代表** 佣金已结算；计佣以联盟订单与结算规则为准。
- 未配置 `JD_CONFIG` 时应用可正常启动，京东转链返回 `PROVIDER_NOT_CONFIGURED`；Cron 同步自动跳过。

参考：[bysubunionid.get（宙斯）](https://jos.jd.com/apilist?apiGroupId=531&apiId=15157&apiName=jd.union.open.promotion.bysubunionid.get)、[京东联盟开放平台](https://union.jd.com/openplatform/api/v2?apiName=jd.union.open.promotion.bysubunionid.get)

## Cloudflare 资源

- Workers（含 Static Assets、cron `*/30 * * * *`）
- D1 `cashyback-db`
- Secret：`JD_CONFIG`
- Vars：`ENVIRONMENT`、`SANDBOX_ENABLED`、`CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`
- Access 策略保护管理路径

`workers_dev` 与 Preview URL 已在 `wrangler.jsonc` 中关闭，避免绕过 Access。

## 许可证

私有自用项目，按仓库约定使用。