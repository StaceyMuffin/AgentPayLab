import { readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'dotenv';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// An explicit setup operation; neither app startup nor preflight creates keys.
export function setupTestnet(envPath = resolve('.env')) {
  let content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const env = parse(content);
  const put = (name, value) => {
    const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=.*$`);
    content = content.split('\n').filter(line => !pattern.test(line)).join('\n');
    content += `${content.endsWith('\n') || !content ? '' : '\n'}${name}=${value}\n`;
    env[name] = value;
  };
  if (!env.X402_PRIVATE_KEY) put('X402_PRIVATE_KEY', generatePrivateKey());
  const payer = privateKeyToAccount(env.X402_PRIVATE_KEY).address;
  if (!env.X402_PAY_TO) {
    if (!env.X402_RECEIVER_PRIVATE_KEY) put('X402_RECEIVER_PRIVATE_KEY', generatePrivateKey());
    put('X402_PAY_TO', privateKeyToAccount(env.X402_RECEIVER_PRIVATE_KEY).address);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(env.X402_PAY_TO)) throw new Error('现有收款地址无效，请在本机检查配置。');
  if (payer.toLowerCase() === env.X402_PAY_TO.toLowerCase()) throw new Error('付款与收款地址必须不同，才能验收资金转移。');
  put('X402_ENABLED', 'true');
  for (const [name, value] of Object.entries({
    X402_MERCHANT_URL: 'http://127.0.0.1:4022',
    X402_FACILITATOR_URL: 'https://x402.org/facilitator',
    BASE_SEPOLIA_RPC_URL: 'https://sepolia.base.org',
  })) if (!env[name]) put(name, value);
  writeFileSync(envPath, content, { mode: 0o600 });
  chmodSync(envPath, 0o600);
  return { network: 'eip155:84532', payer, payTo: env.X402_PAY_TO, configFile: envPath, faucet: 'https://faucet.circle.com/', next: '为付款地址领取 Base Sepolia 测试 USDC，然后运行 npm run live:preflight。' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv.includes('--create-wallets')) {
    console.log('未创建钱包。明确创建本项目专用测试钱包：npm run live:setup -- --create-wallets。私钥只写本机 .env，不会输出。');
  } else {
    try { console.log(JSON.stringify(setupTestnet(), null, 2)); }
    catch { console.error('测试钱包配置未完成。请检查本地 .env 中已有的钱包配置；没有输出任何密钥。'); process.exitCode = 1; }
  }
}
