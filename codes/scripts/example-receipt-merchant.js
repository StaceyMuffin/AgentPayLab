import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createReceiptEIP712, hashCanonical } from '@x402/extensions/offer-receipt';
import { toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

// Independent implementation of the published v1 fields. This fixture merchant
// signs a supplied test settlement; it does not assert an on-chain payment.
export async function merchantResponse(request,data,signer) {
  const b=request.binding;
  const message = {schema:'agentpay.delivery.v1',paymentId:b.paymentId,transaction:b.transaction.toLowerCase(),
    resourceUrl:b.resourceUrl,payer:b.payer.toLowerCase(),payTo:b.payTo.toLowerCase(),asset:b.asset.toLowerCase(),
    amountMicros:String(b.amountMicros),dataHash:toHex(await hashCanonical(data))};
  const fields = [['schema','string'],['paymentId','string'],['transaction','bytes32'],['resourceUrl','string'],
    ['payer','address'],['payTo','address'],['asset','address'],['amountMicros','uint256'],['dataHash','bytes32']];
  const signature=await signer.signTypedData({domain:{name:'AgentPay Delivery',version:'1',chainId:84532},
    types:{Delivery:fields.map(([name,type])=>({name,type}))},primaryType:'Delivery',message});
  const receipt=await createReceiptEIP712({resourceUrl:b.resourceUrl,payer:b.payer,network:b.network,transaction:b.transaction},args=>signer.signTypedData(args));
  return {body:{data},settlement:{extensions:{'offer-receipt':{info:{receipt}},'agentpay.delivery.v1':{info:{receipt:{...message,signature}}}}}};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [requestFile,dataFile,outFile]=process.argv.slice(2);
    if (!outFile) throw new Error('Usage: RECEIPT_EXAMPLE_KEY=... node scripts/example-receipt-merchant.js request.json data.json response.json');
    const signer=privateKeyToAccount(process.env.RECEIPT_EXAMPLE_KEY);
    const response=await merchantResponse(JSON.parse(readFileSync(requestFile,'utf8')),JSON.parse(readFileSync(dataFile,'utf8')),signer);
    writeFileSync(outFile,JSON.stringify(response,null,2)+'\n',{mode:0o600});
  } catch(error) {process.stderr.write(error.message+'\n');process.exitCode=1;}
}
