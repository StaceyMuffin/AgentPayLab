const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const wei = value => typeof value === 'bigint' && value >= 0n ? value : null;
const asString = value => value?.toString() ?? null;

export function readModelRates(value) {
  try {
    const rates = JSON.parse(value || '{}');
    return rates && typeof rates === 'object' && !Array.isArray(rates) ? rates : {};
  } catch {
    return {};
  }
}

export function modelFeeEntry(call, rates) {
  const { provider, model, round, status, responseId, usage } = call;
  const responseModel = typeof call.responseModel === 'string' ? call.responseModel : null;
  const inputTokens = tokenCount(usage?.input_tokens ?? usage?.prompt_tokens);
  const outputTokens = tokenCount(usage?.output_tokens ?? usage?.completion_tokens);
  const inputDetails = usage?.input_tokens_details ?? usage?.prompt_tokens_details;
  const outputDetails = usage?.output_tokens_details ?? usage?.completion_tokens_details;
  const cachedInputTokens = tokenCount(inputDetails?.cached_tokens ?? usage?.cached_tokens);
  const cacheWriteTokens = tokenCount(inputDetails?.cache_write_tokens ?? inputDetails?.cache_creation_input_tokens);
  const config = rates[`${provider}:${responseModel || model}`] ?? rates[`${provider}:${model}`];
  const inputRate = tokenCount(config?.inputPerMillionMicros);
  const outputRate = tokenCount(config?.outputPerMillionMicros);
  const cachedRate = tokenCount(config?.cachedInputPerMillionMicros);
  const measured = inputTokens !== null && outputTokens !== null;
  const cached = cachedInputTokens ?? 0;
  const canEstimate = measured && /^[A-Z]{3}$/.test(config?.currency ?? '')
    && inputRate !== null && outputRate !== null && cached <= inputTokens
    && (!cached || cachedRate !== null) && !cacheWriteTokens;
  let estimate = null;
  if (canEstimate) {
    const scaled = BigInt(inputTokens - cached) * BigInt(inputRate)
      + BigInt(cached) * BigInt(cachedRate ?? 0) + BigInt(outputTokens) * BigInt(outputRate);
    estimate = {
      currency: config.currency,
      amountMicros: String((scaled + 500_000n) / 1_000_000n),
      ratesPerMillionMicros: { input: inputRate, output: outputRate, cachedInput: cachedRate },
      source: 'configured_token_rates',
    };
  }
  return {
    provider, model, responseModel, round, status,
    responseId: typeof responseId === 'string' ? responseId : null,
    inputTokens, outputTokens, totalTokens: tokenCount(usage?.total_tokens),
    cachedInputTokens, cacheWriteTokens, reasoningTokens: tokenCount(outputDetails?.reasoning_tokens),
    usageSource: measured ? 'provider_response' : 'unmeasured',
    billingStatus: estimate ? 'estimated' : 'unmeasured',
    estimate,
  };
}

export function measureNetworkFee(receipt) {
  const gasUsed = wei(receipt.gasUsed);
  const effectiveGasPrice = wei(receipt.effectiveGasPrice);
  const l2ExecutionFee = gasUsed === null || effectiveGasPrice === null ? null : gasUsed * effectiveGasPrice;
  const l1DataFee = wei(receipt.l1Fee);
  const subtotal = l2ExecutionFee === null || l1DataFee === null ? null : l2ExecutionFee + l1DataFee;
  return {
    currency: 'ETH',
    feePayer: /^0x[\da-f]{40}$/i.test(receipt.from ?? '') ? receipt.from : null,
    scope: 'whole_settlement_transaction',
    source: 'rpc_transaction_receipt',
    status: subtotal !== null ? 'measured' : l2ExecutionFee !== null || l1DataFee !== null ? 'partial' : 'unmeasured',
    gasUsed: asString(gasUsed),
    effectiveGasPriceWei: asString(effectiveGasPrice),
    l2ExecutionFeeWei: asString(l2ExecutionFee),
    l1DataFeeWei: asString(l1DataFee),
    l2AndL1FeeWei: asString(subtotal),
  };
}
