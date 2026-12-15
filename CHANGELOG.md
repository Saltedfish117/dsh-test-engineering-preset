# 更新日志

## 0.4.1（2026-12-15）

- 问题文档新增「可直接转发」约束：文中关联的用例 / 问题 / 文档 / 录屏 / 链接必须是负责处理的人能直接访问的；访问不了就不写编号、路径或链接，把必要信息写进正文。
- 问题模板与 Word 示例同步：示例的「补充信息」不再引用无法确认可访问的 `ORDER-047` 用例编号，改成直接写清回归场景；验收点也会在正文中写明。

## 0.4.0（2026-12-15）

问题报告输出改为 Word（.docx）。

### 新增与变更

- test-report 改为输出 `.docx`：一条问题一份 Word 文档，文件名仍为 `<级别>-<功能类别>-<简要描述>-<状态>.docx`；正文用 Word「标题 1」「标题 2」样式，元信息为两列表格，截图内嵌并带图注，页脚带页码。
- 新增 `生成.mjs`：从报告源 JSON 生成 `.docx`；新增 `lib/` 共用模块（ZIP、OOXML 读写与报告生成），仍然只用 Node 内置模块。
- `校验.mjs` 改为读取 `.docx`，校验 H1、七个二级标题、级别、状态、初步定位与内嵌截图；`-Fix` 可自动同步 H1 与元信息「当前状态」。
- `改名.mjs` 改为一次同步 `.docx` 的文件名、H1、元信息「当前状态」与文档属性标题。
- 模板与示例改为 `问题模板.json` 和 `.docx` 示例；README、插件说明、locale 与预设提示词同步更新。

### 升级说明

- 不再生成 Markdown 问题报告，`校验.mjs` 也不再校验 `.md`。已有 Markdown 报告不会自动转换，请按新模板用报告源 JSON 重新生成 Word 报告。

## 0.3.0（2026-12-14）

兼容 DSH 0.3.x（以 `0.3.0-rc.1` 验证）。

### 修复

- 预置清单同步到 DSH 0.3.0-rc.1 的 `ptc` 预置：`@deepseek-ai/dsh-tool-executor-ptc` 改名 `@deepseek-ai/dsh-tool-registry-ptc`，`@deepseek-ai/dsh-tool-office` 改名 `@deepseek-ai/dsh-tool-document`（`office_*` 工具随之变为 `document_*`）。不改这两个包名时，选中「测试工程」会因找不到插件行而无法组装预置。
- 模型目录改用 0.3 的新接口：客户端 `remote.session.modelCatalog()` → `remote.models.catalog()`；Host 端 `sessionController.modelCatalog()` → `modelController.catalog()`。此前「知识库 → 自动复盘」的模型下拉在 0.3 上会加载失败。
- `engines.dsh` 从 `dsh.engines` 移到 `package.json` 顶层，范围改为 `^0.3.0-rc.1`。此前声明放错层级，DSH 并未读取，等于没有兼容性下限。

### 升级说明

- 本版本只支持 DSH 0.3.x；DSH 0.2.x 请继续使用 0.2.0。

## 0.2.0（2026-12-03）

- 新增 `test-case` 技能：按 15 列 CSV 模板写测试用例，自带校验脚本。
- `test-report` 的校验与改名脚本由 PowerShell 迁移到 Node，Windows / macOS / Linux 通用。

## 0.1.0（2026-12-01）

- 新增「测试工程」预设：先问测试用例、需求文档与输出目录，再按统一格式输出 Markdown 问题报告。
- 支持通用规则小节注入、知识库与每轮结束后的自动复盘。
