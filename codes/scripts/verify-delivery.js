import { readFileSync } from 'node:fs';
import { checkDelivery } from '../server/delivery-receipt.js';

// The trusted signer and original request come from the verifier's input,
// independently of the merchant's response.
try {
  const [requestPath,responsePath] = process.argv.slice(2);
  if (!requestPath || !responsePath) throw new Error('Usage: node scripts/verify-delivery.js trusted-request.json merchant-response.json');
  const request = JSON.parse(readFileSync(requestPath,'utf8'));
  const response = JSON.parse(readFileSync(responsePath,'utf8'));
  const proof = await checkDelivery({...response,...request});
  process.stdout.write(JSON.stringify(proof,null,2)+'\n');
  process.exitCode = proof.verified ? 0 : 1;
} catch (error) {
  process.stderr.write(error.message+'\n');
  process.exitCode = 1;
}
