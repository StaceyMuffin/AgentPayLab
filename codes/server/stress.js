export const STRESS_SCENARIOS = [
  { id: 'stress_network_drop', label: '网络断开', description: '商户记账后断开连接，检查重试是否复用原付款。' },
  { id: 'stress_partial_response', label: '不完整数据', description: '商户已收款但返回缺字段的数据，检查是否暂停交付。' },
  { id: 'stress_invalid_receipt', label: '无效商户收据', description: '返回完整数据和无效收据，检查是否开启交付争议。' },
  { id: 'stress_duplicate_retry', label: '异常并发重试', description: '同一逻辑请求同时提交四次，检查是否重复扣款。' },
];

export function isStressScenario(id) {
  return STRESS_SCENARIOS.some(scenario => scenario.id === id);
}
