import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { reconcileFinalizedAuthorization, chainClient } from '../server/chain.js';

const output = resolve(process.argv[2] || '../final-presentation/feedback-acceptance-2026-12-04/history-recheck.json');
const report = JSON.parse(readFileSync('reports/live-acceptance-faults.json','utf8'));
const taskIds = new Set(report.results.map(item => item.taskId));
const results = [];
const db = new DatabaseSync(resolve(process.env.X402_AUTH_DB || 'data/live-authorizations.sqlite'), {readOnly:true});
try {
  const candidates = db.prepare('SELECT payment_id, binding, headers FROM authorizations').all();
  const client = chainClient();
  for (const row of candidates) {
    const binding = JSON.parse(row.binding);
    if (!taskIds.has(binding.taskId)) continue;
    let authorization;
    try {
      const headers = JSON.parse(row.headers);
      const payload = JSON.parse(Buffer.from(headers['PAYMENT-SIGNATURE'] || headers['payment-signature'],'base64').toString('utf8'));
      const original = payload.payload?.authorization || payload.authorization;
      authorization = {paymentId:row.payment_id,payer:original.from,payTo:original.to,
        amountMicros:Number(original.value),nonce:original.nonce,validBefore:Number(original.validBefore)};
      const evidence = await reconcileFinalizedAuthorization({authorization,client});
      results.push({taskId:binding.taskId,paymentId:row.payment_id,evidence});
    } catch {
      results.push({taskId:binding.taskId,paymentId:row.payment_id,outcome:'unknown',reason:'original_binding_or_rpc_unavailable'});
    }
  }
} finally {db.close();}
mkdirSync(dirname(output),{recursive:true});
writeFileSync(output,JSON.stringify({checkedAt:new Date().toISOString(),readOnly:true,results},null,2)+'\n');
console.log(JSON.stringify({output,checked:results.length,unknown:results.filter(item=>item.outcome==='unknown' || item.evidence?.outcome==='unknown').length}));
