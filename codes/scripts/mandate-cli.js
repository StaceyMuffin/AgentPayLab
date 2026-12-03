import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  buildMandateTypedData, buildRevocationTypedData, hashResources, normalizeMandateMessage,
  normalizeRevocationMessage,
} from '../server/mandate.js';

function usage() {
  console.error('用法：\n  MANDATE_PRIVATE_KEY=0x... npm run mandate:sign -- input.json [--out signed.json]\n  MANDATE_PRIVATE_KEY=0x... npm run mandate:revoke -- signed.json [--out revocation.json]');
  process.exitCode = 1;
}

function args() {
  const values = process.argv.slice(3);
  const input = values.find(value => !value.startsWith('--'));
  const outIndex = values.indexOf('--out');
  return { input, output: outIndex >= 0 ? values[outIndex + 1] : null };
}

function account() {
  const key = process.env.MANDATE_PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key || '')) throw new Error('请通过 MANDATE_PRIVATE_KEY 提供独立的用户签名私钥；不要把私钥写进 JSON 或命令参数。');
  return privateKeyToAccount(key);
}

function readJson(filename) {
  if (!filename) throw new Error('缺少输入 JSON 文件。');
  return JSON.parse(readFileSync(resolve(filename), 'utf8'));
}

function output(value, filename) {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (filename) {
    writeFileSync(resolve(filename), json, { mode: 0o600 });
    console.error(`已写入 ${resolve(filename)}`);
  } else process.stdout.write(json);
}

async function sign(inputFile, outputFile) {
  const spec = readJson(inputFile);
  const signer = account();
  const now = Math.floor(Date.now() / 1000);
  const allowedResources = spec.allowedResources;
  const { mandate, allowedResources: resources } = normalizeMandateMessage({
    ...spec,
    principal: signer.address,
    ...(spec.version === 2 ? {version:2,delegate:spec.delegate,parentId:spec.parentId ?? '',parentHash:spec.parentHash ?? `0x${'0'.repeat(64)}`} : {}),
    allowedResourcesHash: hashResources(allowedResources),
    validAfter: spec.validAfter ?? now - 60,
    validBefore: spec.validBefore ?? now + 7 * 24 * 60 * 60,
    nonce: spec.nonce ?? keccak256(stringToHex(`${spec.mandateId}:${now}:${randomUUID()}`)),
    revocationEpoch: spec.revocationEpoch ?? 0,
  }, allowedResources);
  const signature = await signer.signTypedData(buildMandateTypedData(mandate));
  output({
    _中文说明: '这是 principal 签署的 EIP-712 AgentMandate envelope。中文说明不属于签名正文；验签范围是 mandate 与 allowedResources。不要公开私钥。',
    mandate, allowedResources: resources, signature,
  }, outputFile);
}

async function revoke(inputFile, outputFile) {
  const envelope = readJson(inputFile);
  const signer = account();
  if (envelope.mandate?.principal?.toLowerCase() !== signer.address.toLowerCase()) throw new Error('MANDATE_PRIVATE_KEY 不是原授权 principal。');
  const revocation = normalizeRevocationMessage({
    mandateId: envelope.mandate.mandateId,
    principal: signer.address,
    nonce: envelope.mandate.nonce,
    revocationEpoch: Number(envelope.mandate.revocationEpoch || 0) + 1,
    revokedAt: Math.floor(Date.now() / 1000),
  });
  const signature = await signer.signTypedData(buildRevocationTypedData(revocation));
  output({
    _中文说明: '这是 principal 签署的 EIP-712 RevokeMandate envelope。中文说明不属于签名正文；撤销只阻止后续准入，不能撤回已结算转账。',
    revocation, signature,
  }, outputFile);
}

const command = process.argv[2];
const { input, output: outputFile } = args();
try {
  if (command === 'sign') await sign(input, outputFile);
  else if (command === 'revoke') await revoke(input, outputFile);
  else usage();
} catch (error) {
  console.error(`授权工具失败：${error.message}`);
  process.exitCode = 1;
}
