# Moomoo REST feasibility

The Moomoo official Getting Started guide documents a standard HTTPS REST interface, OAuth 2.1 + PKCE S256, and a token response with the actual space-delimited scopes. This is compatible in principle with Workers fetch and Web Crypto. `quote:read` covers market data. `trade:read` covers account assets, positions and historical orders/fills. Write scopes are explicitly separate. Moomoo documents dynamic client registration plus an official consent page. Eligibility of the owner's particular Singapore account, permitted caching, use of an HTTPS callback for the client's registration and an actual token grant remain pending. Singapore equities and futures are currently marked unavailable in Moomoo API market permissions. International account permissions and US promotional quotes depend on the market, entitlements and active conditions. Some subscriptions cost extra; none were purchased. Confirm exact snapshot rate limits and licensing for the approved watchlist and account before live activation. Tiger remains a future fallback after confirming an independently enforceable read-only scope and deployment eligibility.

The reviewed prototype in `src/server/moomoo.ts` constructs a PKCE authorization URL, validates the state and expiration, exchanges an authorization code and verifies that the returned grant has exactly `quote:read`. It exposes one fixed market snapshot path, separate from an account connector interface. Redirects, oversized responses, invalid symbols or broader grants are rejected. It uses the provider's original decimal price token and original date and timestamp. Unverified recent quotes and stale quotes are labeled separately. At V0.3-alpha.1 the module was dormant and used only by tests with a synthetic transport. That version had no account sync, token storage, consent callback route, scheduled refresh, or UI exposed integration. There is no order or cash movement capability.

Before proceeding, confirm registration and eligibility through the official site and seek owner approval. Build a one-use server-side owner-bound state record, encrypted server-side token storage and refresh with actual scope revalidation. The user authorizes only on Moomoo's official consent page. At quote-only acceptance, document provider rate limits and monitor stale values. Evaluate a separately authorized `trade:read` flow with exact account binding before any live positions or cash are read. A quote for a position imported from another broker does not imply that broker's account is synced.

[Getting Started](https://open.moomoo.com/api/overview/getting-started) · [Permissions](https://open.moomoo.com/api/overview/api-authority) · [Fees](https://open.moomoo.com/api/overview/api-fee) · [Rate limits](https://open.moomoo.com/api/overview/rate-limit) · [Snapshot](https://open.moomoo.com/api/quote/realtime/market-snapshot) · [Tiger OpenAPI](https://quant.itigerup.com/openapi/en/)

Tiger's official landing page describes market data authorization as separate from the consumer app and points to its permission and fee catalog. Moomoo was selected for this round because its public REST guide explicitly documents isolated read grants and the token response that echoes them. Tiger account eligibility and an equivalent verified read-only grant remain unresolved. [Tiger permission and pricing](https://quant.itigerup.com/docs/permission)

## Round 6 status

The supplied V2 staging Worker has a configurable owner-authenticated V2 quote path, a one-use encrypted PKCE state, distinct encrypted token storage, and manual read-only quote lookup and disconnect. A grant containing any scope other than exactly `quote:read` is discarded. OAuth credentials are never included in financial backups. Let the user reauthorize after expiry. No live token was obtained, no fees incurred and no actual brokerage connection was opened.

Official documentation rechecked on 2026-11-27 confirms separate IP and endpoint rate limits, paid subscriptions for some instruments, and no Singapore equity or futures quotes in the published matrix. The same material does not independently establish this Singapore account's OAuth eligibility or final subscription fee. In the authorized staging drill, verify the actual grant and exact entitlements before using a single eligible instrument. Aurum currently bounds requests to 12 quote lookups per minute per owner workspace. [Permissions](https://open.moomoo.com/api/overview/api-authority) · [Fees](https://open.moomoo.com/api/overview/api-fee) · [Rate limits](https://open.moomoo.com/api/overview/rate-limit)

## Round 7 eligibility review

Official documents rechecked on 2026-11-27 distinguish the market data `quote:read` scope from account assets, positions and historical fills under `trade:read`. Aurum retains the tested quote-only connector, disabled until approved account-specific acceptance. Cash, positions, fills, dividend and fee connectors still require a separately validated read-only grant and source mapping. Even in the authorized future flow they must be optional import sources and cannot mutate historical ledger records in place.

The published matrix marks Singapore and Malaysia listed securities as unavailable via the quote API. This refers to those markets and does not establish whether a Singapore- or Malaysia-registered account can authorize the API for US equities and ETFs. The published US promotion includes eligible NYSE, NYSE American and Nasdaq equities and ETFs. Promotion terms, instrument permissions, exact fees and rights for retention or distribution must be verified with the owner's official account before activation. No real consent, live quote, account synchronization or billable action was performed. [Scopes](https://open.moomoo.com/api/overview/getting-started) · [Permissions and US promotion](https://open.moomoo.com/api/overview/api-authority) · [Fees](https://open.moomoo.com/api/overview/api-fee)

## V0.6-alpha.1 证券结单优先

Tiger 为首选结单，Moomoo 为辅助。两种定位文字提取规则已有各自的合成月结单样本，提取交易参考号、代码、方向、数量、原币金额、费用、逐笔日期及明确给出的时区时间，以及证券期初和期末数量与期末估值。结单分析适用于同币种 FIFO 和有完整凭证链的持仓。缺少期初成本、报告冲突或期末日期不匹配时展示不足。该版式需用经批准、脱敏的机构结单做适配验收，带密码、扫描图片、期权、公司行动、账户权益和外汇换算仍待验证。结单交易用于凭证报告，未自动过为证券或现金分录；银行及券商现金的既有对账路径继续工作。

| 提供方 | 官方依据与结论 | 上线验收 |
| --- | --- | --- |
| Tiger 新加坡 | OpenAPI 行情与 App 权益独立，可能需另外订阅。官方价格和可用商品以开发者页面或 Tiger App 中的 API Market Data Store 为准。资料列有账户及交易接口，尚未验证唯一所有者账户取得可核验的只读授权。Tiger 未在该公示页给出适用于所有地区和账户的固定报价。 | 优先以结单导入持仓和成交。账户同步等待官方确认可撤销、最小权限及美股数据许可。 |
| Moomoo | 新加坡 App 可取月结单。官方 REST OAuth 2.1 + PKCE 文档列出互相独立的 `quote:read` 和 `trade:read`，后者可查询资产、持仓和历史成交。美股 NYSE、NYSE American、Nasdaq 的部分行情当前为促销权益，NYSE Arcabook 深度需完成非专业投资者问卷，OTC 报价未提供。现有 Worker 仍只接受实际返回的 `quote:read`。 | 新加坡/马来西亚个人资格、实时美股报价与费用需实户官方资格确认。 |

同一行情接口可以按市场与证券代码为两家券商的持仓提供报价，行情记录应附市场时间及权限状态。持仓、成交和现金的同步仍以各券商独立授权及凭证为依据。账户同步及收费订阅均未启用。

来源 [Tiger 新加坡月结单](https://www.itiger.com/sg/help/detail/statement?lang=en_US)、[Tiger OpenAPI 行情价格及权限](https://quant.itigerup.com/openapi/en/java/permission/feePermission.html)、[Moomoo 新加坡月结单](https://www.moomoo.com/sg/manual/topic-14-377)、[Moomoo OAuth 权限](https://open.moomoo.com/api/overview/getting-started)、[Moomoo 行情权限](https://open.moomoo.com/api/overview/api-authority) 和 [Moomoo 费用](https://open.moomoo.com/api/overview/api-fee)。

## V0.7-alpha.1 授权和费用复核

- **Tiger。** 个人 OpenAPI 需要符合开户条件并申请开通。官方文档区分 App 与 API 行情权限，具体 API 商品、延迟和费用在开发者页面或 App 的 API 数据商店确认。其账户能力包含交易接口，本轮未验证新加坡或马来西亚个人实户可以签发并核验仅限读取的授权。Tiger 保持通过结单导入，复核美股 Basic/NBBO 时也应区分 App 和 API 权益。 [开通要求](https://quant.itigerup.com/openapi/en/csharp/overview/openWay.html) · [费用和行情权限](https://quant.itigerup.com/openapi/en/java/permission/feePermission.html) · [新加坡美股行情说明](https://sgp.itiger.com/sg/help/detail/30899224)
- **Moomoo。** 官方 OAuth 2.1 + PKCE 文档列出 `quote:read` 和 `trade:read`，后者可查询账户资产、持仓、订单和成交。当前 Aurum 连接仍接受仅 `quote:read` 的实际授予令牌。官方行情表列出新加坡、马来西亚本地证券未提供 API 报价，美股部分交易所权益有促销和问卷条件。本地市场行情的限制与居住地/开户账户的美股资格是不同问题，需在授权页面核对账户地区、订阅、报价时间和再使用限制。 [授权范围](https://open.moomoo.com/api/overview/getting-started) · [行情权限](https://open.moomoo.com/api/overview/api-authority) · [费用](https://open.moomoo.com/api/overview/api-fee)

同市场、同证券、同交易时段且账户有一致的数据使用权时，可用一份带时间戳的授权报价供两家持仓显示。报价需标明实时或延迟；现金和成交始终来自各自账单或单独的只读授权。真实结单和真实授权尚未验收。用文件验证时先从经批准的脱敏 Tiger 样本确认股息、费用、外币现金、证券标识和交割日，再在独立测试环境验证 Moomoo。本轮未开通订阅或账户连接。

## V0.8 数据管理与行情

Tiger 已发布可撤销的个人 OAuth2 和 HTTPS MCP 报价。Aurum 仅请求 `api.quote:read` 与 `api.basic:read`，核对实际回包，发送固定的 `get_quote` 请求。签名认证会继承账户本身的权限，因此没有采用。Tiger 实时权益与 App 权益独立。缺少实时权益时官方支持延迟报价。这轮未完成 Tiger 的账户、流水及成交同步。 [Tiger OAuth2](https://docs-en.itigerup.com/docs/authentication) · [报价协议与延迟](https://docs-en.itigerup.com/docs/remote-mcp)

Moomoo 行情沿用独立的 `quote:read`。账户快照通过另一份 `trade:read` 授权，仅接受一个明确的 `accid:`，拒绝通配账户或写权限。服务端逐次核对授权账户，再查询资金与持仓并去除卡号和内部账户编号。历史成交和自动入账保留在后续真实机构适配范围。 [授权文档](https://open.moomoo.com/api/overview/getting-started) · [资金](https://open.moomoo.com/api/trading/account/get-funds) · [持仓](https://open.moomoo.com/api/trading/account/get-positions)

Workers 继续使用现有独立市场密钥环。所需开关为 `TIGER_CONNECTION=enabled`、`MOOMOO_CONNECTION=enabled` 或独立的 `MOOMOO_ACCOUNT_CONNECTION=enabled`，需对应官方客户端 ID 和精确回调。回调分别为 `/api/v2/markets/tiger/callback`、`/api/v2/markets/moomoo/callback`、`/api/v2/markets/moomoo-account/callback`。权限与实户适用性需要所有者在官方页面完成。Aurum 根据授权读取报价和快照。真实订阅费用需在官方页面核对。无实户授权时保持结单导入可用。 [Moomoo 权限](https://open.moomoo.com/api/overview/api-authority) · [Moomoo 费用](https://open.moomoo.com/api/overview/api-fee)

### Tiger 账户快照与动态持仓估值

Tiger 账户入口有独立的 OAuth 授权、会话代次和 `/api/v2/markets/tiger-account/callback`。启用条件为 `TIGER_ACCOUNT_CONNECTION=enabled`、官方客户端 ID、已登记的回调和独立市场密钥环。服务端仅接受 `api.account:read`，先确认授权唯一账户，再调用固定的资产和股票持仓查询，仅返回展示所需字段。账户号留在服务端。授权完成后打开券商面板会自动读取快照。Tiger Remote MCP 回包需要在经批准的实户验证中与合成契约测试分开核对。 [Tiger Remote MCP](https://docs-en.itigerup.com/docs/remote-mcp) · [Tiger 资产和持仓字段](https://docs-en.itigerup.com/docs/accounts)

持仓可使用较结单日更新、同证券同币种且未过期的授权行情估算市值。用结单数量和报价做精确十进制运算，保留数量日期、报价时间、来源和时效。该估算与账单市值、券商权益和历史账本分开，暂不做跨币种汇总。
