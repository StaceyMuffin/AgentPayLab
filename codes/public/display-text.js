// Display-only translations for server messages. Stored records stay unchanged.
export const stressScenarios = {
  stress_network_drop: { label: 'Network drop', short: 'Network drop', description: 'Drop the connection after settlement. Check that retries reuse the original payment.' },
  stress_partial_response: { label: 'Incomplete data', short: 'Incomplete data', description: 'The merchant is paid but returns incomplete data. Check that delivery is disputed.' },
  stress_invalid_receipt: { label: 'Invalid receipt', short: 'Invalid receipt', description: 'Return data with an invalid receipt. Check that delivery is disputed.' },
  stress_duplicate_retry: { label: 'Concurrent retries', short: 'Concurrent retries', description: 'Submit the same logical request four times at once. Check for duplicate charges.' },
};

const messages = new Map([
  ['模拟付款已记账，交付证据校验未通过。', 'Simulated payment recorded. Delivery checks failed.'],
  ['请求正在等待可用预算。', 'This request is waiting for available budget.'],
  ['请求被任务预算或撤销策略阻止。', 'Request blocked by budget or revocation controls.'],
  ['原请求已过期或存在交付争议，已停止签发新付款。', 'The original request expired or has a delivery dispute. New payment authorizations are stopped.'],
  ['该付款结果未知；已停止重新签名，请先核对链上交易。', 'Payment is unknown. No new signature will be created; check the original on-chain payment first.'],
  ['原付款结果仍未知。', 'The original payment is still unknown.'],
  ['模拟响应丢失。', 'Simulated response lost.'],
  ['尚未配置 Base Sepolia 支付适配器。', 'Base Sepolia payments are not configured.'],
  ['测试网尚未配置。', 'Testnet payments are not configured.'],
  ['百炼已配置，尚未执行模型连通性验证；API Key 须与访问地址的地域一致。', 'DashScope is configured; a model call has not been verified. The API key and endpoint must use the same region.'],
  ['已配置；尚未执行模型连通性验证。', 'Configured; a model call has not been verified.'],
  ['在本地 .env 中设置 OPENAI_API_KEY 后可用。', 'Set OPENAI_API_KEY in the local .env file to enable this connection.'],
  ['已配置；需启动付费数据服务并为测试钱包领取测试 USDC，尚未验证链上交易。', 'Configured. Start the paid data service and fund the wallet with test USDC. On-chain transactions have not been verified.'],
  ['无法读取 Base Sepolia 余额；未知余额不表示余额为零。', 'Cannot read the Base Sepolia balance. An unknown balance is not a zero balance.'],
  ['付款钱包', 'Payer wallet'],
  ['收款钱包', 'Receiver wallet'],
  ['新对话', 'New chat'],
  ['尚未取得市场数据；请查看请求状态与支付记录。', 'No market data received yet. Check the requests and payment records.'],
  ['尚未取得小时 K 线；请查看请求状态与支付记录。', 'No hourly candles received yet. Check the requests and payment records.'],
  ['Agent 服务尚未启动，请通过项目启动脚本运行。', 'The agent service is not running. Start the app using the project start script.'],
  ['模型或测试支付服务尚未就绪，请检查本机配置并重新启动。', 'The model or test payment service is not ready. Check local settings and restart.'],
  ['任务正在执行或恢复，请等待当前操作完成。', 'The task is running or recovering. Wait for the current action to finish.'],
  ['该任务已结束，无需撤销。', 'This task has finished; revocation is not needed.'],
  ['找不到需要恢复的请求。', 'The request to recover was not found.'],
  ['只允许恢复已有准入记录且付款结果未知的请求。', 'Only an admitted request with an unknown payment can be recovered.'],
  ['原授权恢复适用于 x402 测试网请求；模拟实验使用原有重试与对账。', 'Original-authorization recovery is for x402 testnet requests. Simulated tasks use retries and ledger checks.'],
  ['该请求已完成一次自动恢复；结果仍未知，请使用手动恢复核对原授权。', 'Automatic recovery has run once. The result is still unknown; manually recover the original authorization.'],
  ['签名授权的支付资产与任务不匹配。', 'The signed authorization asset does not match the task.'],
  ['签名授权的收款地址与任务不匹配。', 'The signed authorization receiver does not match the task.'],
  ['任务包含签名授权范围之外的数据资源。', 'The task requests data outside the signed authorization scope.'],
  ['任务单笔上限超过签名授权上限。', 'The per-call task cap exceeds the signed authorization cap.'],
  ['任务预算超过签名授权的任务上限。', 'The task budget exceeds the signed authorization cap.'],
  ['Agent 请求了任务授权范围之外的数据。', 'The agent requested data outside the task scope.'],
  ['服务报价与本地预算预留不一致；停止后续付款并核对交易。', 'The quote differs from the budget reservation. Stop new payments and check the transaction.'],
  ['返回结果与已核验交易不匹配。', 'The returned result does not match the verified transaction.'],
  ['实验引擎已关闭。', 'The local test engine is closed.'],
]);

export function serverText(value = '') {
  const text = String(value ?? '');
  if (messages.has(text)) return messages.get(text);
  const missingSettings = text.match(/^尚需配置：([^。]+)。/);
  if (missingSettings) return `Missing settings: ${missingSettings[1].replaceAll('、', ', ')}.${text.includes('API Key') ? ' The API key and endpoint must use the same region.' : ''}`;
  const snapshots = text.match(/^已取得 (\d+) 份固定合成数据。(\w+) 的示例 24 小时涨幅最高（([^）]+)）。/);
  if (snapshots) return `Received ${snapshots[1]} synthetic data items. ${snapshots[2]} has the highest sample 24-hour change (${snapshots[3]}). Fixed test data, not live market data or investment advice.`;
  const candles = text.match(/^已取得 (\d+) 根 BTC-USD 小时 K 线（冻结快照）。收盘均值 ([\d.]+)，区间 ([\d.]+)–([\d.]+)，窗口首尾变化 ([^%]+)%/);
  if (candles) return `Received ${candles[1]} BTC-USD hourly candles from a frozen snapshot. Mean close: ${candles[2]}; range: ${candles[3]}–${candles[4]}; first-to-last change: ${candles[5]}%. Fixed test data, not live market data or investment advice.`;
  return text;
}

const agentEvents = {
  created: 'Session created', message_received: 'Message received', thinking: 'Model running',
  model_usage: 'Model response received', tool_call: 'Tool called', tool_result: 'Tool result',
  tool_reused: 'Previous tool result reused', tool_rejected: 'Tool request rejected',
  completed: 'Turn completed', interrupted: 'Turn interrupted', stopped: 'Turn stopped',
  stop_requested: 'New tool calls stopped', budget_updated: 'Session budget updated',
  error: 'Execution error', payment_event: 'Payment state updated',
};

export function agentEventText(event) {
  const label = agentEvents[event.type] || serverText(event.message) || event.type;
  return event.details?.tool ? `${label}: ${event.details.tool}` : label;
}
