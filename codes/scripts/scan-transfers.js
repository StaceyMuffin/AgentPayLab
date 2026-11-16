import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanTransfers, publicWallet } from '../server/chain.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const big = (value, name) => {
  if (value === undefined) return undefined;
  try { return BigInt(value); } catch { throw new Error(`${name} 须为区块号。`); }
};

const wallet = publicWallet();
const payer = option('payer', wallet?.payer);
const payTo = option('pay-to', wallet?.payTo ?? process.env.X402_PAY_TO);
if (!payer || !payTo) {
  console.error('缺少 payer / payTo；请配置 X402_PRIVATE_KEY 与 X402_PAY_TO，或显式传 --payer/--pay-to。');
  process.exit(1);
}
const out = option('out', 'transfer-scan');
if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(out)) {
  console.error('--out 须为小写字母、数字或连字符组成的文件名前缀。');
  process.exit(1);
}

let fromBlock;
let toBlock;
let chunkSize;
let maxChunks;
try {
  fromBlock = big(option('from-block', undefined), '--from-block');
  toBlock = big(option('to-block', undefined), '--to-block');
  chunkSize = option('chunk-size', undefined) === undefined ? undefined : Number(option('chunk-size'));
  maxChunks = option('max-chunks', undefined) === undefined ? undefined : Number(option('max-chunks'));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const transfers = await scanTransfers({
  payer, payTo, fromBlock, toBlock,
  ...(chunkSize === undefined ? {} : { chunkSize }),
  ...(maxChunks === undefined ? {} : { maxChunks }),
});
const totalMicros = transfers.reduce((sum, item) => sum + Number(item.amountMicros), 0);
const report = {
  _中文说明: '本文件记录指定 Base Sepolia 区块窗口内的测试 USDC Transfer 扫描；空结果只适用于该窗口，不能证明其他区块没有付款。',
  generatedAt: new Date().toISOString(),
  network: 'eip155:84532',
  payer, payTo,
  range: {
    fromBlock: transfers[0]?.blockNumber ?? fromBlock?.toString() ?? null,
    toBlock: toBlock?.toString() ?? 'latest',
  },
  count: transfers.length,
  totalMicros,
  transfers,
  note: 'This scan is bounded. An empty result does not prove that no payment exists outside the scanned window.',
};
const directory = path.join(root, 'reports');
mkdirSync(directory, { recursive: true });
writeFileSync(path.join(directory, `${out}.json`), JSON.stringify(report, null, 2));
console.table(transfers.map(item => ({
  block: item.blockNumber, tx: item.transactionHash, amountMicros: item.amountMicros,
})));
console.log(`发现 ${transfers.length} 笔 Transfer，合计 ${totalMicros} micros；已写入 reports/${out}.json。`);
