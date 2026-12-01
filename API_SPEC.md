# Private API v1

The Worker in `src/server/worker.ts` serves the private build and authenticates every finance request with Cloudflare Access JWKS. Issuer, audience, expiration, issuance time and a pinned owner subject are required. The edge may renew its session. The browser stores no JWT or financial records in persistent storage. Logout clears state and visits the Access logout endpoint.

| Method and route | Semantics |
| --- | --- |
| GET `/api/v1/state` | Returns `{api:1,revision,state}` plus ETag from the D1 primary. |
| PUT `/api/v1/state` | Validates the full next revision with the existing journal and evidence validators, requires append-only history and atomically commits. |
| POST `/api/v1/migrate` | Validates a supported legacy JSON export and builds missing legacy journal entries. Only revision 0 is eligible. Demo fixture entries and demo FX snapshots are rejected. |
| PUT / GET `/api/v1/files/{sha256}` | Stores or downloads a private content-addressed PDF, PNG or JPEG after validation. PUT requires an existing evidence document and a 256 KiB limit. |
| GET `/api/v1/backup` | Downloads an authenticated, encrypted portable archive. |
| POST `/api/v1/restore` | Validates an encrypted import and restores only into revision 0. The result becomes target revision 1. |

Mutations require the configured exact Origin and `X-Aurum-Intent: write`. Revision writes additionally require a quoted `If-Match` revision and an opaque `Idempotency-Key`. An identical request can be retried with the same key and body. A stale base or key reused with another body returns 409. Clients reread after conflict or uncertain transport outcome before initiating a new financial action. The UI leaves the previous confirmed values visible until it receives acknowledgement. No API responses enter caches.

401 and 403 reject invalid identity or mutation origin. 413, 415 and 422 reject oversized, unsupported or invalid inputs. 429 applies to authenticated buckets of 90 reads, 30 other mutations or four backup downloads per minute. Responses expose a stable error code. Unknown internal failures yield a generic 500. Runtime financial input is bounded to 1.5 MB per state request. The optional browser test uses the actual HTTPS-design API over trusted loopback HTTP, through the real local Worker and the built SPA. It injects a synthetic JWT where the edge normally supplies a signed token.

## Incremental private API v2

Use the Access owner identity and the same mutation-Origin policy. A V2 database and a V1 workspace are mutually exclusive. The database rejects V1 writes after V2 starts and rejects V2 initialization over populated V1 state. V2 writes are append-only. Money remains textual exact integer minor units. Limits apply to each request independently of total history.

| Method and path | Behavior |
| --- | --- |
| GET /api/v2/overview?month=YYYY-MM | Returns the head revision and sequence, chart, exact native balances and monthly totals by currency. |
| POST /api/v2/commands | Accepts bounded `{accounts,events}` with at most 128 of each and at most 256 KiB. Supply quoted `If-Match` and `Idempotency-Key`. An ordinary UI write sends only changes for that transaction. |
| GET /api/v2/events | Optional `account` and `limit` up to 128. Pass both `next` as `before` and the original `through` for the next page. A newer append will not shift existing pages. |
| GET /api/v2/reconciliation | Requires `account`, inclusive `from`, and `to`. Optional `closing` accepts statement minor units and returns the exact difference and match state. |
| POST /api/v2/archives | Creates an authenticated header and returns ID, pinned sequence, part count and completion state. |
| GET /api/v2/archives/{id} | Returns the known part count, pinned sequence and completion status for an existing archive. |
| PUT or GET /api/v2/archives/{id}/{part} | Generate (PUT) or download (GET) a bounded encrypted part. Create parts sequentially. Part 0 is the header. |
| PUT /api/v2/restore/{id}/{part} | In a fresh isolated database, accept the encrypted header at 0, then authenticated parts with current `If-Match` and an idempotency header. Reads are unavailable until the final seal verifies. |
| /api/v2/markets/moomoo/* | Gated status, connect, callback, quote lookup and disconnect. OFF by default. The Access-authenticated OAuth callback GET consumes a one-use state. Other mutations require browser Origin. |

V2 current balances are indexed projections, updated atomically with events and receipts. Date-range reconciliation aggregates indexed daily rows. V2 schema is designed for manual posting and the local scale workload. Existing PDF evidence, transit matching, audited V1 files, account administration and broad V1 import are separate. No cutover of an existing populated V1 workspace occurs. The browser V2 preview uses `build:incremental`, and the V1 private build still uses `build:private`.

## Round 7 unified posting and evidence

The current V2 private build binds receipt, match results, file index, journal appends and projections in the same guarded D1 revision. Legacy encrypted V1 migration is into an empty V2 target only. The authorized legacy source remains separate until acceptance. Checked raw originals are sealed in private R2; PDFs are extracted in the local browser worker and explicitly reviewed, and supported CSV/JSON is re-parsed from bytes in the Worker.

| Route | Behavior |
| --- | --- |
| POST /api/v2/migrate | Accept a supported encrypted V1 archive, including historical metadata, evidence and originals, with revision 0. |
| GET /api/v2/evidence | Evidence batches, exceptions, statement checks and available originals. |
| POST /api/v2/evidence/stage | Stage one source document with base64 bytes and hash verification. The private UI accepts up to 10 files per selection and saves one at a time. |
| POST /api/v2/evidence/action | Confirm, resolve, anchor or reverse using deterministic reconciliation and the shared posting validator. |
| GET /api/v2/evidence/links?event= | Authenticated exhibit links and source transaction references. |
| GET /api/v2/evidence/originals/{sha256} | Authenticated download with no cache and no inline rendering. |
| GET /api/v2/transactions | 50-record activity chronology, pinned cursor, account/currency/type filters and memo/reference search. |
| GET /api/v2/reports?from=&to= | Native-currency balance sheet, salary, income, expense categories, net savings, savings rate and investment cash movement. Report dates use the posting calendar. |
| GET /api/v2/snapshots?currency= | Up to 100 verified legacy snapshots with preserved-date rates and an explicit unavailable value when required FX is missing. |

Normalized CSV retains optional supplied activity, booking and settlement timestamps with offsets and zones. A missing time remains a date or absent. Unsupported or conflicting source layouts stay in review. The upload and evidence-metadata caps remain. The former V0.5 event ceilings have been replaced as described below.

## V0.6-alpha.1 导入与报表

`/api/v2/evidence` 与写入动作通过已索引的来源键及相关撤销/修正记录构造匹配上下文。月结单对账通过每日投影重建区间余额，提交时仍检查全局资金在途余额。5,000 笔事件的全局拒绝已移除。证据文档继续受每批 30 个文件、每份 2 MiB 和 250 行，以及工作区 1,500,000 字节元数据上限约束。

`/api/v2/reports` 从按日、原币、流量类型和分类增量累加的投影读取新事件。迁移 0005 固定旧账本序列边界，报表按序分页重放范围内的旧前缀。前后比较读到不同账本修订号时返回冲突或隐藏比较。结果新增原币工资、已入账交易实现收益、财富期初/变化/余项，以及独立的券商凭证分析。缺证据的结果使用空值。同步重放大型旧前缀仍需远端额度验收，未来可用可暂停的增量回填代替。

## V0.7-alpha.1 私有资源和归档

所有 Worker 资源（主页、图标、清单、JS、PDF Worker 和 API）采用同一个规范 origin 和 Access JWT 校验，并返回 `private, no-store`。V2 原件上限为 4 MiB，证据上传 JSON 请求上限为 6 MiB，每份结构化凭证仍最多 250 行。证据元数据超过 1,000,000 字节后可压缩，解压后的上限是 4 MiB，数据库内编码后的上限是 1,750,000 字节。大型档案仍需分表及分页设计。

`GET /api/v2/wealth-history?currency=SGD&range=1M` 返回 `{from,to,points:[{date,net}]}`。周期为 `1W`、`1M`、`3M`、`6M`、`YTD`、`1Y`、`ALL`。服务端按新加坡账本日期读取每日余额变动，`net` 为整数最小币种单位或 `null`。同一天只保留日终值。入账日期间没有余额变动时，可沿用前一日的账面余额。首个记录之前留空，缺少汇率、已知期初日期或归属的日期返回 `null`。旧客户端省略 `range` 时继续收到数组。经核验的旧快照仍可在财报查看。

加密上传和备份发生配置故障时，错误响应可带固定诊断代码 `detail`。主动诊断 `POST /api/v2/readiness` 需要现有 Access 所有者验证和同源保护。探针使用合成数据检查密钥及 R2 读写。

`POST /api/v2/archives` 可接受标准 UUID v4 的 `Idempotency-Key`，会复用同一加密归档头。逐段 `PUT`/ `GET` 保持原有顺序。客户端在内存续接，同一会话可以恢复网络中断，下载的 ZIP 使用现有 `.ae1` 段布局。授权和访问限制保持不变。

`POST /api/v2/restore/verify` 对加密 ZIP 独立试恢复后返回创建时间、计数及绑定文件摘要的证明。长期数据管理使用 `/api/v2/data/` 下的备份偏好、历史、准备、覆盖和重置接口。覆盖和重置须经过近期签发的 Access 所有者会话、完整安全备份及二次确认。旧空库分段恢复仍支持 `If-Match` 以便续接。

账单的预览确认在前端串接加密暂存和入账两个服务端请求。失败后读取权威修订和批次状态再续接。恢复接口在提交后返回完整性结果 `verified`，以及核验成功时的账本总览。重复提交相同确认令牌复用原收据，防止响应丢失导致二次覆盖。
