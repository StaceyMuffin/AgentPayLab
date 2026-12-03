import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { privateKeyToAccount } from 'viem/accounts';
import { merchantResponse } from '../scripts/example-receipt-merchant.js';
import { checkDelivery } from '../server/delivery-receipt.js';

test('independent merchant interoperates with buyer and offline verifier; tampering cannot confirm delivery',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'agentpay-receipt-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const signer=privateKeyToAccount(`0x${'64'.repeat(32)}`);
  const request={signer:signer.address,unit:'BTC',snapshotId:'example',binding:{paymentId:'example-payment',
    transaction:`0x${'11'.repeat(32)}`,resourceUrl:'http://localhost:4022/market-data/BTC',network:'eip155:84532',
    payer:`0x${'22'.repeat(20)}`,payTo:signer.address,asset:`0x${'33'.repeat(20)}`,amountMicros:1000}};
  const data={unit:'BTC',symbol:'BTC',source:'synthetic',snapshotId:'example',asOf:'2026-12-04T00:00:00Z',price:1,change24h:0,volume24h:1};
  const response=await merchantResponse(request,data,signer);
  assert.equal((await checkDelivery({...response,...request})).verified,true);
  const requestFile=join(dir,'request.json');const responseFile=join(dir,'response.json');
  writeFileSync(requestFile,JSON.stringify(request));writeFileSync(responseFile,JSON.stringify(response));
  const valid=spawnSync(process.execPath,['scripts/verify-delivery.js',requestFile,responseFile],{encoding:'utf8'});
  assert.equal(valid.status,0,valid.stderr);
  for (const defect of ['missing_data','missing_receipt','data','amount','resource','signer']) {
    const copy=structuredClone(response);
    if(defect==='missing_data') delete copy.body.data;
    if(defect==='missing_receipt') delete copy.settlement.extensions['offer-receipt'];
    if(defect==='data') copy.body.data.price=2;
    if(defect==='amount') copy.settlement.extensions['agentpay.delivery.v1'].info.receipt.amountMicros='2000';
    if(defect==='resource') copy.settlement.extensions['agentpay.delivery.v1'].info.receipt.resourceUrl+='bad';
    const trusted=defect==='signer' ? {...request,signer:request.binding.payer} : request;
    assert.equal((await checkDelivery({...copy,...trusted})).verified,false,defect);
  }
  response.body.data.price=99;writeFileSync(responseFile,JSON.stringify(response));
  const invalid=spawnSync(process.execPath,['scripts/verify-delivery.js',requestFile,responseFile],{encoding:'utf8'});
  assert.equal(invalid.status,1);
});
