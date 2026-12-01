import { createReceiptEIP712, hashCanonical, OFFER_RECEIPT, verifyReceiptSignatureEIP712 } from '@x402/extensions/offer-receipt';
import { toHex, verifyTypedData } from 'viem';

export const DELIVERY_SCHEMA = 'agentpay.delivery.v1';
const domain = { name: 'AgentPay Delivery', version: '1', chainId: 84532 };
const types = { Delivery: [
  { name: 'schema', type: 'string' },
  { name: 'paymentId', type: 'string' },
  { name: 'transaction', type: 'bytes32' },
  { name: 'resourceUrl', type: 'string' },
  { name: 'payer', type: 'address' },
  { name: 'payTo', type: 'address' },
  { name: 'asset', type: 'address' },
  { name: 'amountMicros', type: 'uint256' },
  { name: 'dataHash', type: 'bytes32' },
] };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const hexFields = ['transaction', 'payer', 'payTo', 'asset'];

function statement(binding, dataHash) {
  return {
    schema: DELIVERY_SCHEMA,
    paymentId: binding.paymentId, resourceUrl: binding.resourceUrl,
    ...Object.fromEntries(hexFields.map(field => [field, binding[field].toLowerCase()])),
    amountMicros: String(binding.amountMicros),
    dataHash,
  };
}

export async function signDelivery({ signer, binding, data }) {
  const merchantReceipt = await createReceiptEIP712({
    resourceUrl: binding.resourceUrl, payer: binding.payer,
    network: binding.network, transaction: binding.transaction,
  }, args => signer.signTypedData(args));
  const message = statement(binding, toHex(await hashCanonical(data)));
  const signature = await signer.signTypedData({ domain, types, primaryType: 'Delivery', message });
  return { merchantReceipt, deliveryReceipt: { ...message, signature } };
}

export function validDeliveredData(data, unit, snapshotId) {
  if (!data || data.unit !== unit || !data.snapshotId || (snapshotId && data.snapshotId !== snapshotId) || !Number.isFinite(Date.parse(data.asOf))) return false;
  if (unit.includes(':')) {
    const hour = Number(unit.split(':')[1]);
    return data.source === 'binance-snapshot' && data.symbol === 'BTC' && data.hour === hour
      && Number.isSafeInteger(data.time) && data.time > 0
      && ['open','high','low','close','volume','price','change24h'].every(key => Number.isFinite(data[key]))
      && data.price === data.close && data.low <= Math.min(data.open, data.close) && data.high >= Math.max(data.open, data.close);
  }
  return data.source === 'synthetic' && data.symbol === unit
    && ['price','change24h','volume24h'].every(key => Number.isFinite(data[key]));
}

export async function checkDelivery({ body, settlement, binding, signer, unit, snapshotId, validateData }) {
  const merchantReceipt = settlement?.extensions?.[OFFER_RECEIPT]?.info?.receipt;
  const deliveryReceipt = settlement?.extensions?.[DELIVERY_SCHEMA]?.info?.receipt;
  const dataValid = validateData ? Boolean(validateData(body?.data)) : validDeliveredData(body?.data, unit, snapshotId);
  let receiptValid = false;
  try {
    if (merchantReceipt?.format === 'eip712') {
      const proof = await verifyReceiptSignatureEIP712(merchantReceipt);
      receiptValid = same(proof.signer, signer) && proof.payload.version === 1
        && same(proof.payload.payer, binding.payer) && same(proof.payload.transaction, binding.transaction)
        && proof.payload.resourceUrl === binding.resourceUrl && proof.payload.network === binding.network;
    }
  } catch { /* invalid merchant receipt */ }
  let bindingValid = false;
  const dataHash = dataValid ? toHex(await hashCanonical(body.data)) : null;
  if (dataValid && receiptValid && deliveryReceipt) {
    const expected = statement(binding, dataHash);
    if (Object.keys(expected).every(field => deliveryReceipt[field] === expected[field])) {
      try {
        bindingValid = await verifyTypedData({
          address: signer, domain, types, primaryType: 'Delivery', message: expected, signature: deliveryReceipt.signature,
        });
      } catch { /* invalid binding signature */ }
    }
  }
  return {
    dataValid, receiptValid, bindingValid, verified: dataValid && receiptValid && bindingValid,
    dataHash, schema: DELIVERY_SCHEMA, paymentId: binding.paymentId, signer: receiptValid ? signer : null,
    reason: !dataValid ? 'invalid_data' : !receiptValid ? 'invalid_or_missing_receipt' : !bindingValid ? 'invalid_or_missing_binding' : null,
    ...(bindingValid ? { merchantReceipt, deliveryReceipt } : {}),
  };
}
