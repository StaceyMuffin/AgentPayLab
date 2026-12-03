import { getAddress, hashTypedData, isAddressEqual, keccak256, stringToHex, verifyTypedData } from 'viem';

export const MANDATE_DOMAIN = Object.freeze({
  name: 'AgentPay Lab',
  version: '1',
  chainId: 84532,
});

export const SIMULATED_NETWORK = 'agentpay:simulated';
export const SIMULATED_ASSET = 'simulated:USDC';
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export const MANDATE_TYPES = Object.freeze({
  AgentMandate: [
    { name: 'mandateId', type: 'string' },
    { name: 'principal', type: 'address' },
    { name: 'agentId', type: 'string' },
    { name: 'allowedResourcesHash', type: 'bytes32' },
    { name: 'payTo', type: 'address' },
    { name: 'network', type: 'string' },
    { name: 'asset', type: 'string' },
    { name: 'perCallCapMicros', type: 'uint256' },
    { name: 'taskCapMicros', type: 'uint256' },
    { name: 'dailyCapMicros', type: 'uint256' },
    { name: 'validAfter', type: 'uint64' },
    { name: 'validBefore', type: 'uint64' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'revocationEpoch', type: 'uint32' },
  ],
});

export const REVOCATION_TYPES = Object.freeze({
  RevokeMandate: [
    { name: 'mandateId', type: 'string' },
    { name: 'principal', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'revocationEpoch', type: 'uint32' },
    { name: 'revokedAt', type: 'uint64' },
  ],
});

const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const agentPattern = /^[a-z0-9][a-z0-9:._-]{0,127}$/i;
const resourcePattern = /^market-data\/(?:BTC|ETH|SOL|hour\/(?:1(?:4[4-9]|5\d|6[0-7])))$/;
const bytes32Pattern = /^0x[0-9a-fA-F]{64}$/;

function mandateError(message, code = 'MANDATE_INVALID') {
  return Object.assign(new Error(message), { code, status: 400 });
}

function integer(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw mandateError(`${name} 必须是 ${min}–${max} 的整数。`);
  return value;
}

function address(value, name) {
  try { return getAddress(value || ZERO_ADDRESS); }
  catch { throw mandateError(`${name} 必须是有效的 EVM 地址。`); }
}

export function canonicalResources(resources) {
  if (!Array.isArray(resources) || !resources.length || resources.length > 200)
    throw mandateError('allowedResources 必须包含 1–200 个数据资源。');
  const normalized = [...new Set(resources.map(value => typeof value === 'string' ? value.trim() : ''))].sort();
  if (normalized.length !== resources.length || normalized.some(value => !resourcePattern.test(value)))
    throw mandateError('allowedResources 含重复项或不受支持的数据资源。');
  return normalized;
}

export function hashResources(resources) {
  return keccak256(stringToHex(JSON.stringify(canonicalResources(resources))));
}

export function normalizeMandateMessage(message, allowedResources) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw mandateError('mandate 内容无效。');
  const resourcesHash = hashResources(allowedResources);
  const mandate = {
    mandateId: typeof message.mandateId === 'string' ? message.mandateId : '',
    principal: address(message.principal, 'principal'),
    agentId: typeof message.agentId === 'string' ? message.agentId.trim() : '',
    allowedResourcesHash: message.allowedResourcesHash,
    payTo: address(message.payTo, 'payTo'),
    network: typeof message.network === 'string' ? message.network.trim() : '',
    asset: typeof message.asset === 'string' ? message.asset.trim() : '',
    perCallCapMicros: integer(message.perCallCapMicros, 'perCallCapMicros', { max: 1_000_000 }),
    taskCapMicros: integer(message.taskCapMicros, 'taskCapMicros', { max: 1_000_000 }),
    dailyCapMicros: integer(message.dailyCapMicros, 'dailyCapMicros', { max: 1_000_000_000 }),
    validAfter: integer(message.validAfter, 'validAfter', { max: 0xffffffffffff }),
    validBefore: integer(message.validBefore, 'validBefore', { max: 0xffffffffffff }),
    nonce: message.nonce,
    revocationEpoch: integer(message.revocationEpoch, 'revocationEpoch', { max: 0xffffffff }),
  };
  if (message.version !== undefined && message.version !== 2) throw mandateError('不支持的授权版本。');
  if (message.version === 2) {
    mandate.version = 2;
    mandate.delegate = address(message.delegate, 'delegate');
    mandate.parentId = message.parentId;
    mandate.parentHash = message.parentHash;
    if (isAddressEqual(mandate.delegate, ZERO_ADDRESS)) throw mandateError('delegate 不能是零地址。');
    if (typeof mandate.parentId !== 'string' || (mandate.parentId && !idPattern.test(mandate.parentId))
      || !bytes32Pattern.test(mandate.parentHash || '')) throw mandateError('父授权绑定无效。');
    if (!mandate.parentId && mandate.parentHash !== `0x${'0'.repeat(64)}`) throw mandateError('根授权 parentHash 必须为零。');
  }
  if (!idPattern.test(mandate.mandateId)) throw mandateError('mandateId 只能使用小写字母、数字和连字符。');
  if (isAddressEqual(mandate.principal, ZERO_ADDRESS)) throw mandateError('principal 不能是零地址。');
  if (!agentPattern.test(mandate.agentId)) throw mandateError('agentId 格式无效。');
  if (!bytes32Pattern.test(mandate.allowedResourcesHash || '') || mandate.allowedResourcesHash.toLowerCase() !== resourcesHash.toLowerCase())
    throw mandateError('allowedResourcesHash 与资源清单不一致。');
  if (!bytes32Pattern.test(mandate.nonce || '')) throw mandateError('nonce 必须是 bytes32。');
  if (!mandate.network || !mandate.asset) throw mandateError('network 和 asset 不能为空。');
  if (mandate.validBefore <= mandate.validAfter) throw mandateError('validBefore 必须晚于 validAfter。');
  if (mandate.taskCapMicros < mandate.perCallCapMicros) throw mandateError('任务上限不能低于单次上限。');
  if (mandate.dailyCapMicros < mandate.perCallCapMicros) throw mandateError('每日上限不能低于单次上限。');
  return { mandate, allowedResources: canonicalResources(allowedResources) };
}

export function buildMandateTypedData(message) {
  const types = message.version === 2 ? { AgentMandate: [
    ...MANDATE_TYPES.AgentMandate,
    { name: 'version', type: 'uint32' },
    { name: 'delegate', type: 'address' },
    { name: 'parentId', type: 'string' },
    { name: 'parentHash', type: 'bytes32' },
  ] } : MANDATE_TYPES;
  return { domain: MANDATE_DOMAIN, types, primaryType: 'AgentMandate', message };
}

export async function verifyMandateEnvelope(envelope, { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw mandateError('签名授权文件无效。');
  const { mandate, allowedResources } = normalizeMandateMessage(envelope.mandate, envelope.allowedResources);
  if (!/^0x[0-9a-fA-F]{130}$/.test(envelope.signature || '')) throw mandateError('EIP-712 signature 格式无效。');
  const verified = await verifyTypedData({ address: mandate.principal, signature: envelope.signature, ...buildMandateTypedData(mandate) });
  if (!verified) throw mandateError('EIP-712 签名与 principal 不匹配。', 'MANDATE_SIGNATURE_INVALID');
  if (mandate.validBefore <= nowSeconds) throw mandateError('该签名授权已经过期。', 'MANDATE_EXPIRED');
  return {
    mandate,
    allowedResources,
    signature: envelope.signature,
    mandateHash: hashTypedData(buildMandateTypedData(mandate)),
  };
}

export function normalizeRevocationMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw mandateError('撤销消息无效。');
  const normalized = {
    mandateId: typeof message.mandateId === 'string' ? message.mandateId : '',
    principal: address(message.principal, 'principal'),
    nonce: message.nonce,
    revocationEpoch: integer(message.revocationEpoch, 'revocationEpoch', { min: 1, max: 0xffffffff }),
    revokedAt: integer(message.revokedAt, 'revokedAt', { max: 0xffffffffffff }),
  };
  if (!idPattern.test(normalized.mandateId) || !bytes32Pattern.test(normalized.nonce || '')) throw mandateError('撤销消息标识或 nonce 无效。');
  return normalized;
}

export function buildRevocationTypedData(message) {
  return { domain: MANDATE_DOMAIN, types: REVOCATION_TYPES, primaryType: 'RevokeMandate', message };
}

export async function verifyRevocationEnvelope(envelope, mandateRecord, { nowSeconds = Math.floor(Date.now() / 1000), maxClockSkewSeconds = 300 } = {}) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw mandateError('签名撤销文件无效。');
  const message = normalizeRevocationMessage(envelope.revocation);
  if (!/^0x[0-9a-fA-F]{130}$/.test(envelope.signature || '')) throw mandateError('撤销签名格式无效。');
  if (message.mandateId !== mandateRecord.id || !isAddressEqual(message.principal, mandateRecord.principal) || message.nonce.toLowerCase() !== mandateRecord.nonce.toLowerCase())
    throw mandateError('撤销消息与原授权不匹配。', 'MANDATE_REVOCATION_MISMATCH');
  if (message.revocationEpoch <= Number(mandateRecord.revocation_epoch || 0)) throw mandateError('撤销 epoch 必须递增。', 'MANDATE_REVOCATION_REPLAY');
  if (Math.abs(message.revokedAt - nowSeconds) > maxClockSkewSeconds) throw mandateError('撤销时间与服务器时间相差超过 5 分钟。');
  const verified = await verifyTypedData({ address: mandateRecord.principal, signature: envelope.signature, ...buildRevocationTypedData(message) });
  if (!verified) throw mandateError('撤销签名与 principal 不匹配。', 'MANDATE_SIGNATURE_INVALID');
  return { message, signature: envelope.signature, revocationHash: hashTypedData(buildRevocationTypedData(message)) };
}

export function resourcesForTask({ workload, units }) {
  return workload === 'hours'
    ? units.map(unit => `market-data/hour/${Number(String(unit).split(':')[1])}`)
    : units.map(unit => `market-data/${unit}`);
}

export function agentIdForMode(agentMode) {
  return `agentpay:${agentMode}`;
}
