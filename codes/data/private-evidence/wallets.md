# 钱包与历史验收记录（本地私有，不提交）

网络：Base Sepolia `eip155:84532`
测试 USDC：`0x036CbD53842c5426634e7929541eC2318f3dCF7e`
以下均为**公开测试网地址和交易哈希**，不含私钥。私钥只在本地 `.env`（已 gitignore）。

## 1. 项目 Codes 钱包（当前配置）

| 角色 | 地址 | 2026-11-16 余额 |
| --- | --- | ---: |
| Payer | `0x15d312e112a882dF8c5DD6409A85476c6A2726b8` | 19.885 测试 USDC |
| Merchant / payTo | `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC` | 0.115 测试 USDC |
| MetaMask 账号名 | 未记录 | — |

### 合并版真实任务

| 运行 | 任务 ID | 金额 | 交易 |
| --- | --- | ---: | --- |
| 脚本规划器 | `2caa6831-c30d-45c5-b283-77910eb3eb0d` | 0.001 USDC | `0xe505df7f7dae8080473251c31be160243cdad739926cdba7067b1136988c5ebd` |
| Qwen `qwen-plus` | `1794128d-f407-471f-b59f-383b607987b9` | 0.001 USDC | `0xdba31964bfb285d0339a858cad42920cb564530f6208dbf504e9655a17ad41c7` |
| post-mandate normal | `8d345d0c-12d6-4d73-8746-7f751481bf7d` | 0.003 USDC | `0xeee2901fa47b0e14ecc0a1681b504dd6aacb05fbdcd90b3d049a8a2bc616c76e`, `0x4bfdea9d020360c496d6fe8de1409aeaf9a78bb9f4b3e916c77959fb085d8491`, `0xf9bb1f858fd710eb7e08d1957ecf50a1f6b691e96e539d92bac55b8b13e2cc14` |

post-mandate 正常验收的 mandate principal 回退为付款私钥（未设置 `MANDATE_PRIVATE_KEY`）；仅用于本地验收，不证明 principal 与付款人分离。

两笔都发生在 EIP-712 签名 mandate 合入之前，只能证明 x402 支付/恢复链路。

### 合并前 Codes 原型真实运行

| 运行 | 交易 |
| --- | --- |
| `real:smoke` | `0x30dba9397f313ae8d286fdd05d9dc4c161673e065874d20da95221b2036aa994` |
| `real:broker` | `0x26ef58f2f3e0f525ac2a7ca6546035c5344f97e24e82baa17d316be56955dc6e` |
| `real:faults:onchain` normal | `0xa89375e2448478c2eae12d7b9485a476e3fc4c2ab3dc25ad3779f38d941075e1` |
| `real:faults:onchain` drop | `0x77bd5d708ff1a40da0fc30f6e31cfbb427b2c298bc00239f1460d5a9292ac3fd` |
| `real:faults:onchain` timeout | `0xc2b8481d6daf3a67ea21f233473dafcb8403655d60773d5437866a24775b3e5f` |
| `real:faults:onchain` duplicate | `0xe741d2030e64dd1ff565933102cf11f117292b14ce1cea89e113125cfe7d0e68` |

## 2. 2026-11-14 的 5017 版本钱包（现已不再配置）

| 角色 | 地址 | 2026-11-16 余额 |
| --- | --- | ---: |
| Payer | `0x3De1568eE6C3dbB6791B2CBC734ae5E3a0befce8` | 19.939 测试 USDC |
| Merchant / payTo | `0xb16AeB673CA2c5b874dfB100f1F00475BBb7f830` | 0.061 测试 USDC |
| MetaMask 账号名 | `AgentPay 测试付款` | — |

| 运行 | 交易 |
| --- | --- |
| 基础付款 | `0xf5940c37f163a83bd93fdd6f7a97534a2df089c616864c5ce266d64ee8e23607` |
| 真实 Qwen + 真实付款 | `0x078b0a9fb8cdfc686e5993b6f0f6e6378bc899d48755d083a2cbec46d2ace353` |
| 付款后丢响应并复用原签名 | `0x0656defb09ea122359d48934ddbd70f24a7cd5afb6c83bc3f5384a5e38065e68` |

## 3. 使用说明

- 这些都是测试网地址/交易，可在 Basescan 查询；没有真实资金。
- 私钥、API key 不在此文件，也不应写进仓库。
- 公开仓库推送前运行 `npm run sanitize`，把公开文档和 evidence 中的地址/交易哈希替换为占位符；本文件在 `data/` 下，已被 gitignore。
