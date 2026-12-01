import 'dotenv/config';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { getAdapterStatus } from '../server/adapters.js';

// Starts services only. Wallet creation, faucet requests and payments are explicit.
const children = [];
let stopping = false;
const start = file => {
  const child = spawn(process.execPath, [file], {cwd:resolve('.'),env:process.env,stdio:'inherit'});
  children.push(child);
  return child;
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
};
process.on('SIGINT',stop);
process.on('SIGTERM',stop);

if (getAdapterStatus().x402.configured) {
  const merchantUrl = new URL(process.env.X402_MERCHANT_URL || 'http://127.0.0.1:4022');
  const port = String(process.env.X402_MERCHANT_PORT || 4022);
  if (merchantUrl.hostname === '127.0.0.1' && merchantUrl.port === port && merchantUrl.pathname === '/') {
    const health = async () => {
      try {
        const response = await fetch(new URL('/health',merchantUrl),{signal:AbortSignal.timeout(1000),redirect:'error'});
        const body = await response.json();
        const signer = process.env.X402_RECEIPT_SIGNER || process.env.X402_PAY_TO;
        return response.ok && body.agentPayments === true && body.network === 'eip155:84532' && body.priceMicros === 1000
          && typeof body.receiptSigner === 'string' && body.receiptSigner.toLowerCase() === signer?.toLowerCase();
      } catch { return false; }
    };
    if (!(await health())) {
      const merchant = start('server/live-merchant.js');
      const deadline = Date.now()+15_000;
      while (!stopping && merchant.exitCode === null && Date.now()<deadline) {
        if (await health()) break;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
      if (!await health()) console.error('商户尚未就绪；实验台仍会启动，可在接入说明中检查连接。');
    }
  }
}
if (!stopping) {
  const server = start('server/index.js');
  server.on('exit',code => { stop(); process.exitCode=code || 0; });
}
