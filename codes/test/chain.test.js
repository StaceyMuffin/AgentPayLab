import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { checkTestnet, chainClient, findAuthorizationTransaction, probeAuthorization, publicWallet, reconcileFinalizedAuthorization, verifyTestnetPayment } from '../server/chain.js';
import { LIVE_NETWORK, PRICE_MICROS, TEST_USDC } from '../server/adapters.js';

// Public test fixtures only; no environment files or external services are used.
const FIXTURE_KEY = `0x${'12'.repeat(32)}`;
const PAYER = privateKeyToAccount(FIXTURE_KEY).address;
const PAY_TO = `0x${'23'.repeat(20)}`;
const OTHER = `0x${'45'.repeat(20)}`;
const TX = `0x${'ab'.repeat(32)}`;
const ENV = {
  X402_ENABLED: 'true', X402_PRIVATE_KEY: FIXTURE_KEY, X402_PAY_TO: PAY_TO,
  X402_MERCHANT_URL: 'http://127.0.0.1:4022', X402_FACILITATOR_URL: 'https://facilitator.example',
};

function transfer({ token = TEST_USDC, from = PAYER, to = PAY_TO, value = 1000n, logIndex = 2 } = {}) {
  return {
    address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    transactionHash: TX, blockNumber: 100n, logIndex,
  };
}

function verifierClient({ chainId = 84532, status = 'success', transactionHash = TX, logs = [transfer()], head = 105n, receiptError } = {}) {
  const calls = [];
  return {
    calls,
    getChainId: async () => { calls.push('getChainId'); return chainId; },
    getTransactionReceipt: async ({ hash }) => {
      calls.push('getTransactionReceipt'); assert.equal(hash, TX);
      if (receiptError) throw receiptError;
      return { status, transactionHash, blockNumber: 100n, logs };
    },
    getBlockNumber: async () => { calls.push('getBlockNumber'); return head; },
  };
}

const verifyInput = client => ({ transactionHash: TX, payer: PAYER, payTo: PAY_TO, amountMicros: PRICE_MICROS, client });

test('expired authorization releases only after a finalized unused nonce check', async () => {
  const block = { number:106n, hash:`0x${'12'.repeat(32)}`, timestamp:599n };
  let used = false;
  let blockChanged = false;
  const client = {
    getChainId:async () => 84532,
    getBlock:async query => query.blockNumber && blockChanged ? { ...block, hash:TX } : block,
    readContract:async query => { assert.equal(query.blockNumber, block.number); return used; },
    getLogs:async () => [],
  };
  const authorization = { payer:PAYER, payTo:PAY_TO, nonce:TX, amountMicros:PRICE_MICROS, validBefore:600 };
  const resolve = () => reconcileFinalizedAuthorization({ authorization, client });
  assert.equal((await resolve()).outcome, 'unknown');
  block.timestamp = 600n;
  assert.equal((await resolve()).outcome, 'expired_unpaid');
  blockChanged = true;
  await assert.rejects(resolve, /区块发生变化/);
  blockChanged = false;
  used = true;
  assert.equal((await resolve()).outcome, 'unknown', 'used nonce without matching transfer never releases funds');
});

test('late settlement requires the original nonce in the same canonical finalized Transfer receipt', async () => {
  const abi = parseAbi(['event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)']);
  const nonce = `0x${'98'.repeat(32)}`;
  const block = { number:105n, hash:`0x${'12'.repeat(32)}`, timestamp:601n };
  const blockHash = `0x${'34'.repeat(32)}`;
  const authorization = { payer:PAYER, payTo:PAY_TO, nonce, amountMicros:PRICE_MICROS, validBefore:600 };
  const logs = [transfer(), { address:TEST_USDC,
    topics:encodeEventTopics({ abi, eventName:'AuthorizationUsed', args:{ authorizer:PAYER, nonce } }), data:'0x' }];
  let receiptBlockHash = blockHash;
  const client = {
    ...verifierClient(),
    getBlock:async query => query.blockNumber === 100n ? { hash:blockHash } : block,
    getTransactionReceipt:async () => ({ status:'success', transactionHash:TX, blockNumber:100n, blockHash:receiptBlockHash, logs }),
    readContract:async () => true,
    getLogs:async () => [],
  };
  const resolve = () => reconcileFinalizedAuthorization({ authorization, transactionHint:TX, client });
  assert.equal((await resolve()).outcome, 'settled');
  receiptBlockHash = block.hash;
  assert.equal((await resolve()).outcome, 'unknown');
  receiptBlockHash = blockHash;
  logs.pop();
  assert.equal((await resolve()).outcome, 'unknown');
});

function challenge({ payTo = PAY_TO, token = TEST_USDC, amount = '1000', url = 'http://127.0.0.1:4022/market-data/BTC', network = LIVE_NETWORK } = {}) {
  const required = { x402Version: 2, resource: { url }, extensions: { 'payment-identifier': {} },
    accepts: [{ network, scheme: 'exact', amount, asset: token, payTo }] };
  return new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(required)).toString('base64') } });
}

function preflightFixture({ balance = 5000n, chainId = 84532, decimals = 6, challengeOptions, supported = true } = {}) {
  const fetches = [];
  const reads = [];
  return {
    fetches, reads,
    client: {
      getChainId: async () => { reads.push('getChainId'); return chainId; },
      readContract: async request => {
        reads.push(request.functionName);
        assert.equal(request.address, TEST_USDC);
        if (request.functionName === 'balanceOf') { assert.deepEqual(request.args, [PAYER]); return balance; }
        assert.equal(request.functionName, 'decimals'); return decimals;
      },
    },
    fetchImpl: async (url, options) => {
      fetches.push({ url, options });
      if (url.endsWith('/supported')) return Response.json({ kinds: supported ? [{ x402Version: 2, scheme: 'exact', network: LIVE_NETWORK }] : [] });
      assert.equal(url, 'http://127.0.0.1:4022/market-data/BTC');
      return challenge(challengeOptions);
    },
  };
}

test('public wallet reveals only public identifiers and never environment secrets', () => {
  const info = publicWallet({ ...ENV, DASHSCOPE_API_KEY: 'model-secret-fixture', RPC_SECRET: 'rpc-secret-fixture' });
  assert.deepEqual(info, { payer: PAYER, payTo: PAY_TO, network: LIVE_NETWORK, token: TEST_USDC });
  const text = JSON.stringify(info);
  for (const secret of [FIXTURE_KEY, 'model-secret-fixture', 'rpc-secret-fixture']) assert.equal(text.includes(secret), false);
  assert.equal(publicWallet({}), null);
  assert.equal(publicWallet({ ...ENV, X402_PRIVATE_KEY: 'invalid-private-key' }), null);
  assert.equal(publicWallet({ ...ENV, X402_PAY_TO: 'invalid-address' }), null);
});

test('RPC transport refuses remote plaintext HTTP before any network access', () => {
  assert.throws(() => chainClient({ BASE_SEPOLIA_RPC_URL: 'http://rpc.example' }), /HTTPS/);
  assert.throws(() => chainClient({ BASE_SEPOLIA_RPC_URL: 'file:///tmp/rpc' }), /HTTPS/);
  assert.ok(chainClient({ BASE_SEPOLIA_RPC_URL: 'http://127.0.0.1:8545' }));
});

test('preflight is entirely read-only: supported discovery, unsigned 402 challenge and token reads', async () => {
  const fixture = preflightFixture();
  const result = await checkTestnet({ env: ENV, ...fixture });
  assert.equal(result.ready, true);
  assert.equal(result.sendsPayment, false);
  assert.equal(result.checks.chain.balanceMicros, '5000');
  assert.equal(result.checks.merchant.status, 402);
  assert.equal(fixture.fetches.length, 2);
  for (const { options } of fixture.fetches) {
    assert.ok(options.method === undefined || options.method === 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body, undefined);
    const headers = new Headers(options.headers);
    assert.equal(headers.has('PAYMENT-SIGNATURE'), false);
    assert.equal(headers.has('Authorization'), false);
  }
  assert.deepEqual(fixture.reads.sort(), ['balanceOf', 'decimals', 'getChainId'].sort());
  assert.equal(JSON.stringify(result).includes(FIXTURE_KEY), false);
});

test('preflight readiness requires funding, correct chain/token decimals and supported facilitator', async () => {
  for (const options of [{ balance: 999n }, { chainId: 1 }, { decimals: 18 }, { supported: false }]) {
    const result = await checkTestnet({ env: ENV, ...preflightFixture(options) });
    assert.equal(result.ready, false, JSON.stringify(options, (_key, value) => typeof value === 'bigint' ? String(value) : value));
    assert.equal(result.sendsPayment, false);
  }
  const disabled = await checkTestnet({ env: { ...ENV, X402_ENABLED: 'false' }, ...preflightFixture() });
  assert.equal(disabled.ready, false);
});

test('preflight rejects mismatched payee, token, price, network and resource before signing', async () => {
  for (const challengeOptions of [
    { payTo: OTHER }, { token: OTHER }, { amount: '1001' }, { network: 'eip155:1' }, { url: 'http://127.0.0.1:4022/market-data/ETH' },
  ]) {
    const result = await checkTestnet({ env: ENV, ...preflightFixture({ challengeOptions }) });
    assert.equal(result.checks.merchant.ok, false);
    assert.equal(result.ready, false);
  }
});

test('preflight sanitizes downstream failure details and never exposes provider credentials', async () => {
  const secret = 'private-provider-details-do-not-return';
  const result = await checkTestnet({ env: ENV,
    fetchImpl: async () => { throw new Error(secret); },
    client: { getChainId: async () => { throw new Error(secret); } },
  });
  assert.equal(result.ready, false);
  assert.equal(Object.values(result.checks).every(check => check.ok === false), true);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes(FIXTURE_KEY), false);
});

test('chain verification proves one matching USDC Transfer and reports confirmation evidence', async () => {
  const client = verifierClient({ logs: [transfer({ token: OTHER, logIndex: 1 }), transfer()] });
  const result = await verifyTestnetPayment(verifyInput(client));
  assert.equal(result.verified, true);
  assert.equal(result.evidence, 'rpc_transfer_log');
  assert.equal(result.network, LIVE_NETWORK);
  assert.equal(result.chainId, 84532);
  assert.equal(result.token, TEST_USDC);
  assert.equal(result.payer, PAYER);
  assert.equal(result.payTo, PAY_TO);
  assert.equal(result.amountMicros, 1000);
  assert.equal(result.blockNumber, '100');
  assert.equal(result.confirmations, '6');
  assert.equal(result.logIndex, 2);
  assert.match(result.explorerUrl, /sepolia\.basescan\.org\/tx\/0x/);
  assert.equal(JSON.stringify(result).includes(FIXTURE_KEY), false);
});

test('chain verification rejects wrong-chain receipts without querying the transaction', async () => {
  const client = verifierClient({ chainId: 1 });
  await assert.rejects(verifyTestnetPayment(verifyInput(client)), /Base Sepolia/);
  assert.deepEqual(client.calls, ['getChainId']);
});

test('chain verification rejects wrong token, payer, recipient, amount and ambiguous matching transfers', async () => {
  for (const logs of [
    [], [transfer({ token: OTHER })], [transfer({ from: OTHER })], [transfer({ to: OTHER })],
    [transfer({ value: 999n })], [transfer(), transfer({ logIndex: 3 })],
  ]) {
    const client = verifierClient({ logs });
    await assert.rejects(verifyTestnetPayment(verifyInput(client)), /唯一匹配/);
    assert.equal(client.calls.includes('getBlockNumber'), false);
  }
});

test('failed, unknown, mismatched or not-yet-covered transactions cannot become verified', async () => {
  for (const options of [
    { status: 'reverted' }, { receiptError: new Error('TransactionReceiptNotFound') },
    { transactionHash: `0x${'cd'.repeat(32)}` }, { head: 99n },
  ]) await assert.rejects(verifyTestnetPayment(verifyInput(verifierClient(options))));
});

test('invalid hashes, addresses and out-of-policy amounts fail before RPC access', async () => {
  const client = verifierClient();
  for (const changes of [
    { transactionHash: 'pending' }, { payer: 'not-an-address' }, { payTo: 'not-an-address' },
    { amountMicros: 1001 }, { amountMicros: -1 }, { amountMicros: 1000.5 },
  ]) await assert.rejects(verifyTestnetPayment({ ...verifyInput(client), ...changes }), /参数无效/);
  assert.equal(client.calls.length, 0);
});

test('authorization probe reads USDC state and discovers the AuthorizationUsed transaction', async () => {
  const nonce = `0x${'cd'.repeat(32)}`;
  const reads = [];
  const queries = [];
  const client = {
    getChainId: async () => 84532,
    readContract: async request => {
      reads.push(request.functionName);
      assert.equal(request.address, TEST_USDC);
      assert.equal(request.functionName, 'authorizationState');
      assert.equal(request.args[1], nonce);
      return true;
    },
    getBlockNumber: async () => 1000n,
    getLogs: async request => { queries.push([request.fromBlock, request.toBlock]); return [{ transactionHash: TX }]; },
  };
  const evidence = await probeAuthorization({ payer: PAYER, nonce, client });
  assert.equal(evidence.used, true);
  assert.equal(evidence.transactionHash, TX);
  assert.deepEqual(reads, ['authorizationState']);
  assert.deepEqual(queries, [[801n, 1000n]]);
});

test('unused authorization is reported without a tx and without claiming non-submission', async () => {
  let queried = false;
  const client = {
    getChainId: async () => 84532,
    readContract: async () => false,
    getBlockNumber: async () => 1000n,
    getLogs: async () => { queried = true; return []; },
  };
  const evidence = await probeAuthorization({ payer: PAYER, nonce: `0x${'ef'.repeat(32)}`, client });
  assert.equal(evidence.used, false);
  assert.equal(evidence.transactionHash, undefined);
  assert.equal(queried, false);
});

test('authorization tx discovery scans backwards in bounded chunks', async () => {
  const nonce = `0x${'12'.repeat(32)}`;
  const windows = [];
  const client = {
    getChainId: async () => 84532,
    getBlockNumber: async () => 1000n,
    getLogs: async request => {
      windows.push([request.fromBlock, request.toBlock]);
      return request.toBlock === 800n ? [{ transactionHash: TX }] : [];
    },
  };
  assert.equal(await findAuthorizationTransaction({ payer: PAYER, nonce, client }), TX);
  assert.deepEqual(windows, [[801n, 1000n], [601n, 800n]]);
});
