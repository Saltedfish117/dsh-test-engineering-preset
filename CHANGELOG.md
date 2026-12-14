# 更新日志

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
