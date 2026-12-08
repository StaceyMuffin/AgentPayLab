# JSON 文件中文说明与例外

## English Summary

This document specifies how JSON artifacts in the AgentPay Lab repository carry human-readable metadata: every JSON file intended for reading, reports, examples, or exports places a `_中文说明` field first in the object, because JSON has no native comment syntax and true `//` or `/* */` comments are invalid. The field is purely descriptive reading metadata and is excluded from experiment computation and from the EIP-712 signed payload. It then lists the exceptions where the field must not be inserted: npm-generated `package-lock.json` files, the design tool's fixed-schema `.impeccable/design.json`, and the immutable archived Binance raw response whose original SHA-256 is used for provenance verification. `package.json` does carry the field, which npm ignores, and CSV files similarly omit comment rows so Excel and statistical scripts can read them directly.

---

项目中面向阅读、实验报告、示例和导出的 JSON，统一把 `_中文说明` 放在对象的第一个字段。JSON 标准不支持 `//` 或 `/* */` 注释，因此不能使用真正的注释语法；`_中文说明` 是阅读元数据，不参与实验计算或 EIP-712 签名正文。

以下文件不能直接插入说明字段：

- `package-lock.json` 和根目录 `package-lock.json`：由 npm 生成并维护，人工插入字段可能在安装依赖时被覆盖，也不应修改锁文件语义。
- `.impeccable/design.json`：由设计工具的固定 schema 管理；文件内部已经包含中文 `description` 和中文颜色显示名，但不增加未知顶层字段。
- `fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json`：这是 Binance 原始数组响应的不可变归档，其原始 SHA-256 用于来源核验。插入说明元素会改变数组结构和原始哈希。对应中文来源、时间窗和哈希见 [DATA.md](DATA.md)。

`package.json` 已加入 `_中文说明`，npm 会忽略该自定义阅读字段；需要理解各命令时请看 [README.zh-CN.md](README.zh-CN.md)。

CSV 文件同样不插入注释行，以保持 Excel 和统计脚本可直接读取；各 CSV 的中文口径见 [reports/README.md](reports/README.md)。
