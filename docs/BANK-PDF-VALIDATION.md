# 银行 PDF 核心验收

附件交换协议用于核对账户归属、来源哈希、流水标识和金额精度。PDF 提取以真实公开示例的文字及列坐标和人工核对的日期及金额为对照。客户文件仅由所有者在自己的设备核验。

## 公开版式实测

| 文档 | 版式 | 正确日期与金额 / 原文笔数 | 整期差额 | 逐笔检查 |
| --- | --- | --- | --- | --- |
| POSB 发布的银行综合账单示例 | 有文字层，识别成功 | 5/5 | SGD 0.00 | 第 2 页第 3 笔，原文余额比从期初重算低 SGD 5,500.00。该份账单留待核对。 |
| DBS 发布的财富综合账单示例中的存款流水表 | 有文字层，识别成功 | 2/2 | SGD 0.00 | 期初、期末及印出的逐笔余额均吻合。 |
| NEA 公布的 OCBC Business Growth Account 样张 | 图像 PDF，无可核对流水正文 | 不可计算 | 不可计算 | 仅能确认双层表头、列顺序和账期位置。 |

本次公开样本中有可提取流水表 **2/3**，可独立人工核对的流水日期与金额吻合 **7/7**。两份有流水的公开样本均标注 2020 年 12 月，不能由此推算客户自用 POSB 或 OCBC 账单的识别率。

- [POSB 官方综合账单示例](https://www.posb.com.sg/personal/support/iwov-resources/posb_ps3revamp/article-detail/images/consolidated-statements/bank-consolidated-statements.pdf)
- [DBS 官方财富综合账单示例](https://www.dbs.com.sg/personal/support/iwov-resources/dbs_ps3revamp/article-detail/images/consolidated-statements/wealth-consolidated-statements.pdf)
- [新加坡国家环境局公开 OCBC 样张](https://www.nea.gov.sg/docs/default-source/our-services/public-cleanliness/ctrg-annex-f---bank-statement-sample.pdf)

## 跨月财务回归（合成资料）

9 月和 10 月各使用 POSB、OCBC 仿版 PDF，共四份和九笔记录。九笔日期和金额均符合预期，四份整期差额均为零。两笔同日同额消费保留。改版重叠样本合并三笔有逐笔余额证明的流水，另有一笔缺乏余额证据留待核对。一组明确共享参考号的 POSB 与 OCBC 转账成功匹配，工资凭证关联一个已入账的银行工资记录。两个账户在 9 月合计 SGD 101.50，10 月合计 SGD 131.00。

Workerd 测试预存无法识别的 PDF 后，用同一来源的结构化资料补齐流水，随后确认可下载原始加密归档中的 PDF。另一份预存 PDF 经改进解析器复传后提取到纸面有效流水。由于账单和原账本的期初余额不符，后台保留原件和待核对状态，余额及分录数量保持不变。

## 设备端核验

「录入 → 在此设备核验银行 PDF」支持多选 PDF、CSV、PNG 和 JPEG。浏览器运行实际用于导入的解析器。可填入原账单独立点算的流水笔数和期末余额，在本机查看提取笔数、整期差额和逐笔异常。下载的脱敏 JSON 只含版式坐标、格式、阶段结果、异常位置和候选数量。核验不上传文件或写入账本。

运行 `AURUM_PUBLIC_PDF_DIR=/path/to/public-samples node --test tests/public-bank-pdf.mjs` 可重跑公开 PDF 的逐笔核对。输入文件命名为 `posb.pdf`、`dbs-wealth.pdf`、`ocbc.pdf`。核对覆盖日期、币种、带方向的金额、原件中有列出的余额、期初期末余额以及差异。PDF 原件始终在仓库之外。

当前带文字层的导入要求确认唯一账户、原件币种及期初期末余额。相邻或跨页余额不一致会留待核对。多账户、多币种合并段落、真实客户不同月份的流水与跨行匹配仍待设备端验收。扫描 PDF 和截图可在浏览器本地预览英文 OCR，最多四页或 2500 万像素。识别文字仅在预览显示。若本机重建了银行表格，并且原件币种、日期、逐笔和整期余额可核对，可在用户确认原件笔数和期初、期末余额后进入相同的入账流程。无法核实的扫描件仍作为原件处理。
