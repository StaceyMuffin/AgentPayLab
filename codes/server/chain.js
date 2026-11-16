import { createPublicClient, erc20Abi, getAddress, http, parseAbi, parseAbiItem, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { LIVE_NETWORK, TEST_USDC, PRICE_MICROS } from './adapters.js';

export const HOUR_PRICE_MICROS = 10000;
const authorizationAbi = parseAbi(['function authorizationState(address authorizer, bytes32 nonce) view returns (bool)']);
const AUTHORIZATION_USED = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

export function publicWallet(env = process.env) {
  try {
    const payer = privateKeyToAccount(env.X402_PRIVATE_KEY).address;
    if (!/^0x[0-9a-fA-F]{40}$/.test(env.X402_PAY_TO || '')) return null;
    return { payer, payTo: env.X402_PAY_TO, network: LIVE_NETWORK, token: TEST_USDC };
  } catch { return null; }
}

export function chainClient(env = process.env) {
  const url = new URL(env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('RPC 必须使用 HTTPS 或本地 HTTP。');
  return createPublicClient({ chain: baseSepolia, transport: http(url.href, { timeout: 12_000, retryCount: 0 }) });
}

export async function checkTestnet({ env = process.env, client, fetchImpl = fetch } = {}) {
  const wallet = publicWallet(env);
  const checks = {};
  const run = async (name, fn) => {
    try { checks[name] = { ok: true, ...(await fn()) }; }
    catch { checks[name] = { ok: false, message: ({ facilitator:'公共 facilitator 无法连接或不支持 x402 v2 exact Base Sepolia。', chain:'RPC 无法连接、网络不符或代币信息无效。', merchant:'商户未就绪或未返回符合授权范围的 HTTP 402 报价。' })[name] }; }
  };
  await Promise.all([
    run('facilitator', async () => {
      const response = await fetchImpl(`${(env.X402_FACILITATOR_URL || 'https://x402.org/facilitator').replace(/\/$/,'')}/supported`, { signal:AbortSignal.timeout(12_000), redirect:'error' });
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (!body.kinds?.some(k => k.x402Version === 2 && k.scheme === 'exact' && k.network === LIVE_NETWORK)) throw new Error();
      return { network:LIVE_NETWORK, scheme:'exact' };
    }),
    run('chain', async () => {
      if (!wallet) return { ok:false, message:'尚未配置有效的测试付款钱包与收款地址。' };
      const rpc = client || chainClient(env);
      if (await rpc.getChainId() !== 84532) throw new Error();
      const [balance, decimals] = await Promise.all([
        rpc.readContract({ address:TEST_USDC, abi:erc20Abi, functionName:'balanceOf', args:[wallet.payer] }),
        rpc.readContract({ address:TEST_USDC, abi:erc20Abi, functionName:'decimals' }),
      ]);
      if (decimals !== 6) throw new Error();
      return { chainId:84532, balanceMicros:balance.toString(), funded:balance >= BigInt(PRICE_MICROS), minimumMicros:PRICE_MICROS };
    }),
    run('merchant', async () => {
      if (!wallet) return { ok:false, message:'尚未配置收款地址。' };
      const url = new URL('market-data/BTC', `${(env.X402_MERCHANT_URL || 'http://127.0.0.1:4022').replace(/\/$/,'')}/`).href;
      const response = await fetchImpl(url, { signal:AbortSignal.timeout(12_000), redirect:'error', headers:{Accept:'application/json'} });
      const encoded = response.headers.get('PAYMENT-REQUIRED');
      if (response.status !== 402 || !encoded) throw new Error();
      const required = JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
      const offer = required.accepts?.find(r => r.network === LIVE_NETWORK && r.scheme === 'exact' && r.amount === String(PRICE_MICROS) && r.asset?.toLowerCase() === TEST_USDC.toLowerCase() && r.payTo?.toLowerCase() === wallet.payTo.toLowerCase());
      if (required.x402Version !== 2 || required.resource?.url !== url || !required.extensions?.['payment-identifier'] || !offer) throw new Error();
      return { status:402, priceMicros:PRICE_MICROS, network:LIVE_NETWORK, payTo:offer.payTo, token:offer.asset };
    }),
  ]);
  return { checkedAt:new Date().toISOString(), wallet, checks, ready:Boolean(env.X402_ENABLED === 'true' && wallet && Object.values(checks).every(c=>c.ok) && checks.chain?.funded), sendsPayment:false, faucet:'https://faucet.circle.com/' };
}

export async function verifyTestnetPayment({ transactionHash, payer, payTo, amountMicros = PRICE_MICROS, client, env = process.env }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash || '') || ![payer,payTo].every(v => /^0x[0-9a-fA-F]{40}$/.test(v || '')) || !Number.isSafeInteger(amountMicros) || ![PRICE_MICROS, HOUR_PRICE_MICROS].includes(amountMicros)) throw new Error('链上核验参数无效。');
  const rpc = client || chainClient(env);
  if (await rpc.getChainId() !== 84532) throw new Error('RPC 网络不是 Base Sepolia。');
  const receipt = await rpc.getTransactionReceipt({ hash:transactionHash });
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== transactionHash.toLowerCase()) throw new Error('链上交易未成功。');
  const transfers = parseEventLogs({ abi:erc20Abi, logs:receipt.logs.filter(log => log.address.toLowerCase() === TEST_USDC.toLowerCase()), eventName:'Transfer', strict:true });
  const matching = transfers.filter(log => log.args.from.toLowerCase() === payer.toLowerCase() && log.args.to.toLowerCase() === payTo.toLowerCase() && log.args.value === BigInt(amountMicros));
  if (matching.length !== 1) throw new Error('未找到唯一匹配付款人、收款人、币种与金额的链上 Transfer。');
  const head = await rpc.getBlockNumber();
  if (head < receipt.blockNumber) throw new Error('RPC 区块高度尚未覆盖该交易。');
  return { verified:true, evidence:'rpc_transfer_log', checkedAt:new Date().toISOString(), network:LIVE_NETWORK, chainId:84532, transactionHash, token:TEST_USDC, payer, payTo, amountMicros, blockNumber:receipt.blockNumber.toString(), confirmations:(head-receipt.blockNumber+1n).toString(), logIndex:matching[0].logIndex, explorerUrl:`https://sepolia.basescan.org/tx/${transactionHash}` };
}

/**
 * Read-only EIP-3009 authorization probe. `used` means the nonce has been
 * consumed on chain; it does not by itself prove the data was delivered, and a
 * false value does not prove the payment was never submitted (the facilitator
 * may still be pending).
 */
export async function probeAuthorization({ payer, nonce, client, env = process.env }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(payer || '') || !/^0x[0-9a-fA-F]{64}$/.test(nonce || '')) throw new Error('授权状态探测参数无效。');
  const rpc = client || chainClient(env);
  if (await rpc.getChainId() !== 84532) throw new Error('RPC 网络不是 Base Sepolia。');
  const authorizer = getAddress(payer);
  const used = await rpc.readContract({ address: TEST_USDC, abi: authorizationAbi, functionName: 'authorizationState', args: [authorizer, nonce] });
  let transactionHash;
  if (used) transactionHash = await findAuthorizationTransaction({ payer: authorizer, nonce, client: rpc, env });
  return { used: Boolean(used), transactionHash, checkedAt: new Date().toISOString(), network: LIVE_NETWORK, chainId: 84532, payer: authorizer, nonce };
}

/**
 * Discover the settlement transaction for a used nonce via AuthorizationUsed.
 * The public Base Sepolia RPC caps eth_getLogs at 200 blocks, so scan backwards
 * in bounded chunks. Absence is reported as undefined, not as proof.
 */
export async function findAuthorizationTransaction({ payer, nonce, client, env = process.env, chunks = 10 }) {
  const rpc = client || chainClient(env);
  if (await rpc.getChainId() !== 84532) throw new Error('RPC 网络不是 Base Sepolia。');
  const authorizer = getAddress(payer);
  let toBlock = await rpc.getBlockNumber();
  const size = 200n;
  for (let index = 0; index < chunks; index++) {
    const fromBlock = toBlock >= size ? toBlock - size + 1n : 0n;
    const logs = await rpc.getLogs({ address: TEST_USDC, event: AUTHORIZATION_USED, args: { authorizer, nonce }, fromBlock, toBlock });
    if (logs.length) return logs[0].transactionHash;
    if (fromBlock === 0n) break;
    toBlock = fromBlock - 1n;
  }
  return undefined;
}

/**
 * Discover USDC Transfers between a payer and payTo in a bounded window.
 * The public Base Sepolia RPC caps eth_getLogs at 200 blocks, so the scan is
 * explicit about the range and never claims that absence proves no payment.
 */
export async function scanTransfers({
  payer, payTo, fromBlock, toBlock, client, env = process.env,
  chunkSize = 200, maxChunks = 50,
} = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(payer || '') || !/^0x[0-9a-fA-F]{40}$/.test(payTo || ''))
    throw new Error('scanTransfers 需要有效的 payer 与 payTo。');
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 200)
    throw new Error('chunkSize 须为 1–200 的整数。');
  if (!Number.isSafeInteger(maxChunks) || maxChunks < 1 || maxChunks > 1000)
    throw new Error('maxChunks 须为 1–1000 的整数。');
  const rpc = client || chainClient(env);
  if (await rpc.getChainId() !== 84532) throw new Error('RPC 网络不是 Base Sepolia。');
  const latest = toBlock ?? await rpc.getBlockNumber();
  const start = fromBlock ?? (latest >= BigInt(chunkSize * maxChunks) ? latest - BigInt(chunkSize * maxChunks) + 1n : 0n);
  if (start > latest) throw new Error('fromBlock 不能大于 toBlock。');
  const requestedChunks = Number((latest - start) / BigInt(chunkSize)) + 1;
  if (requestedChunks > maxChunks)
    throw new Error(`扫描范围需要 ${requestedChunks} 个区块分段，超过 maxChunks=${maxChunks}。`);
  const from = getAddress(payer);
  const to = getAddress(payTo);
  const transfers = [];
  for (let cursor = start; cursor <= latest; cursor += BigInt(chunkSize)) {
    const end = cursor + BigInt(chunkSize) - 1n > latest ? latest : cursor + BigInt(chunkSize) - 1n;
    const logs = await rpc.getLogs({ address: TEST_USDC, event: TRANSFER, args: { from, to }, fromBlock: cursor, toBlock: end });
    for (const log of logs) {
      transfers.push({
        transactionHash: log.transactionHash,
        blockNumber: log.blockNumber?.toString?.() ?? String(log.blockNumber),
        logIndex: log.logIndex,
        from: log.args.from,
        to: log.args.to,
        amountMicros: log.args.value?.toString?.() ?? String(log.args.value),
      });
    }
  }
  return transfers.sort((a, b) => (BigInt(a.blockNumber) < BigInt(b.blockNumber) ? -1 : BigInt(a.blockNumber) > BigInt(b.blockNumber) ? 1 : a.logIndex - b.logIndex));
}
