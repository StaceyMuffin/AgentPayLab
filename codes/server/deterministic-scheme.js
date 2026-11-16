import { authorizationTypes, findDefaultAsset } from '@x402/evm';
import { getAddress } from 'viem';

/**
 * x402 `exact` client scheme with a caller-supplied EIP-3009 nonce.
 *
 * A deterministic nonce makes retries of one logical request reuse the exact
 * same authorization, so it can settle at most once on chain. This is a plain
 * JavaScript port of Codes/mvp/src/x402-real/deterministic-scheme.ts.
 */
export class DeterministicExactEvmScheme {
  constructor(signer, nonce) {
    this.signer = signer;
    this.nonce = nonce;
    this.scheme = 'exact';
    this.findDefaultAsset = findDefaultAsset;
  }

  async createPaymentPayload(x402Version, requirements) {
    const extra = requirements.extra ?? {};
    if (extra.assetTransferMethod && extra.assetTransferMethod !== 'eip3009') {
      throw new Error(`确定性 nonce 方案只支持 eip3009，收到 ${extra.assetTransferMethod}。`);
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(this.nonce || '')) throw new Error('确定性 nonce 必须是 32 字节十六进制。');
    if (!extra.name || !extra.version) throw new Error('支付报价缺少 EIP-712 domain 的 name/version。');
    const chainId = Number(String(requirements.network).split(':')[1]);
    if (!Number.isSafeInteger(chainId)) throw new Error('支付报价缺少有效网络。');
    const timeout = Number(requirements.maxTimeoutSeconds);
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('支付报价缺少有效的 maxTimeoutSeconds。');
    const now = Math.floor(Date.now() / 1_000);
    const authorization = {
      from: this.signer.address,
      to: getAddress(requirements.payTo),
      value: String(requirements.amount),
      validAfter: '0',
      validBefore: String(now + Math.floor(timeout)),
      nonce: this.nonce,
    };
    const signature = await this.signer.signTypedData({
      domain: {
        name: extra.name,
        version: extra.version,
        chainId,
        verifyingContract: getAddress(requirements.asset),
      },
      types: authorizationTypes,
      primaryType: 'TransferWithAuthorization',
      message: {
        from: getAddress(authorization.from),
        to: getAddress(authorization.to),
        value: BigInt(authorization.value),
        validAfter: 0n,
        validBefore: BigInt(authorization.validBefore),
        nonce: authorization.nonce,
      },
    });
    return { x402Version, payload: { authorization, signature } };
  }
}
