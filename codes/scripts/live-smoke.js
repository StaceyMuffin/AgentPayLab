import 'dotenv/config';
import { getAdapterStatus, purchaseLiveData } from '../server/adapters.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function getSmokeInput(argv) {
  const index = argv.indexOf('--id');
  const explicit = argv.find(value => value.startsWith('--id='))?.slice(5) ?? (index >= 0 ? argv[index + 1] : undefined);
  const id = explicit ?? 'manual-smoke-v1';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('--id 应为 1–80 位字母、数字、下划线或连字符。');
  return { taskId: id, logicalId: `${id}:BTC`, paymentId: `${id}:BTC`, asset: 'BTC' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(getAdapterStatus(), null, 2));
  if (!process.argv.includes('--pay')) {
    console.log('只检查配置，未调用模型或发送支付。实际测试：npm run live:check -- --pay（首次支出 0.001 测试 USDC）。');
    console.log('默认 ID 为 manual-smoke-v1，重复运行会恢复同一付款；仅在明确开始新实验时使用 --id 新标识。');
  } else {
    try {
      const input = getSmokeInput(process.argv.slice(2));
      console.log(`付款实验 ID：${input.taskId}。同一 ID 复用原授权；未知状态下不要改用新 ID。`);
      const result = await purchaseLiveData(input);
      console.log(JSON.stringify({ transactionHash: result.transactionHash, network: result.network, amountMicros: result.amountMicros, data: result.data }, null, 2));
    } catch (error) { console.error(error.code || 'LIVE_CHECK_FAILED', error.message); process.exitCode = 1; }
  }
}
