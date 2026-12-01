# Evidence and import

Level 1 captures bytes locally, hashes with SHA-256 before decoding, validates normalized formats and stages a pending batch. One batch accepts up to 10 files and each file is limited to 256 KiB. Bank CSV accepts up to 250 records per file. No network upload occurs. Demo backups retain structured evidence, hash, file name, parser version, import time, observation range and file/row locators. Original binaries are not retained. Retained format, bytes ownership, encryption and access are separate production decisions.

| Parser / recognized format | Status |
| --- | --- |
| `aurum-bank-v1` | Normalized CSV with institution, account, required bank reference, transaction date, posted date, optional value date, currency, signed amount, explicit type, description, counterparty and transfer reference. Stable bank reference and SHA-256 address different duplicate classes. Row locator Rn is logical CSV record index after the header. |
| `aurum-payroll-v1` | Normalized JSON. P1 locates the filed payslip. Gross and net must reconcile exactly with line items. Historical work months and precision retained. |
| `aurum-balance-v1` | Normalized JSON with institution-reported period, opening and closing. Values are independent evidence, never auto-adjustment inputs. |
| PDF, image | Hash and retain metadata; report extraction unavailable. Renamed sample PDF is covered by regression. No OCR or cross-format matching claim. |
| DBS/POSB, OCBC Wealth, SMRT, Tiger, Moomoo source-native documents | Institution-specific extraction unavailable. A new adapter must output the normalized envelope with source locators and pass its own fixtures. |
| Excel and OCR/AI | Design boundary only. No provider or OCR service in use. |

Synthetic fixtures live under `tests/fixtures/round3/`. Downloadable examples in `public/samples/` use synthetic institution codes. `finance/evidence.ts` is the adapter boundary. Separate staged and confirmed status allows the user to preview without affecting balances. Mixed outcomes preserve valid staged documents and show failed files for selection and retry. Same bytes under a different name create no new document. Overlapping statements reuse the same provider-key event or show a conflict if the records differ. Earlier CSV remains an explicit compatibility workflow with the original heuristics.

File processing runs sequentially in the browser with per-file progress. A general background task runner, encrypted blobs, provider-native PDF/Excel, screenshot extraction, cross-format extraction equivalence and durable retry queues remain future work. `tests/evidence.test.ts` and the browser evidence flow verify the implemented path.

## V0.2.4 text PDFs and image observations

PDF.js reads born-digital PDF text with page and XY coordinates. The parsers check issuer/title and supported column labels. They recover ordered columns from each page header and associate cells by coordinates. The independently generated PDF fixtures exercise compressed content and a repeated second-page table header.

| Layout | Retained fields and behavior |
| --- | --- |
| DBS/POSB Statement of Account | Distinct transaction, posting and optional value dates, original reference, signed debit/credit, reported running balance, and page/row/Y. Explicit statement range, opening and closing. Check every equation and report closing discrepancy without rounding it away. If any equation fails, hold the file's bank rows while preserving the report. |
| OCBC Wealth Report | Dated per-account/product balance, original currency and page/row. Evidence only, without generated cash flow or net-worth addition. |
| SMRT Payslip | Work periods, overtime fields, arrears, deduction, gross, net and bank reference. Gross and net must reconcile. Only a matching bank event posts wages, once. |
| Image observation | Optional local Tesseract CLI for the labelled synthetic receipt shape. Import the PNG and generated JSON together or separately. JSON identifies the exact raw image SHA-256. An observation attaches to a uniquely sourced bank event only when account, institution, original reference, date, currency and signed amount agree. OCR alone cannot post. |
| Tiger, Moomoo, Excel, scanned statements, alternate native layouts | Unavailable in this release. No provider-native sample or coverage claim. |

The PDF worker is bundled and same-origin. Extraction stays local, disables eval and external resource packs, and bounds file size, pages, text items and time. Unknown layouts are retained as unsupported and known malformed layouts fail validation. Browser uploads retain structured fields and hashes, without retaining source bytes. Round 3 backups retain their original format and are accepted. New optional source-location fields coexist with legacy Rn CSV locators.

Reproduce the labelled screenshot extraction with `python scripts/ocr-evidence.py tests/fixtures/round4/receipt.png`. Reproduce the PDF fixtures with `python scripts/round4-fixtures.py` using ReportLab. All samples are synthetic. Proprietary template changes and production documents need independent verification.

## Round 5 private mode

Parsing remains client-side through the same bounded adapters and is confirmed through the Worker. Parsed evidence is revisioned. Stored PDF, PNG and JPEG originals are separately encrypted after a valid signed upload, with a retry path and an explicit failure if originals could not be stored. Limit is 256 KiB per original. No real statement corpus was used. Tiger and Moomoo statement parsing and automatic browser OCR remain pending. See [API](API_SPEC.md).

## 标准 JSON 交换

[版本、字段、来源及录入流程](docs/EXCHANGE-0.1.md) 说明 POSB、OCBC、SMRT 和 Tiger 数据包。预览及确认均校验完整的输入，确认阶段重新对照最新账本版本。

## 银行 PDF 核心验收

按发行机构标记、表头语义和列位置识别存款流水表。源文件指纹用于找到同一份原件，结构化数据另有确认指纹。新证据与已有流水逐笔核对。按版本公开真实版式、提取和对账分母。 [验证记录](docs/BANK-PDF-VALIDATION.md)

当前浏览器通过同源资源运行 PDF.js 和 Tesseract.js。在选择 PDF、CSV 或图片时，本地生成预览。图片和扫描 PDF 的英文识别文字仅在预览中显示。用户确认后，私人工作区仍使用既有 Worker 权限、账本版本校验和加密原件库。静态构建可独立托管演示和本机核验入口。普通凭证文件上限 4 MiB，图像 PDF 的本机 OCR 上限四页。 [开发状态与边界](docs/IMPORT-PROGRESS.md)

## 扫描件核验

Tesseract 的词框在设备内转换为银行解析器的行列坐标。可入账候选需要可信数字、原件币种、日期与方向、完整的每笔原件余额及期初期末对账。独立输入的原件流水笔数和期初、期末余额必须一致，核对记录随原件保存。识别不足的扫描保留文字参考和原件。OCR 不创建独立账本。
