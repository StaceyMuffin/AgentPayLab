import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const staged = process.argv.includes('--staged');

function parseEnv() {
  if (!existsSync(envPath)) return { active: {}, commented: {} };
  const active = {};
  const commented = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^(#\s*)?([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    const [, comment, key, raw] = match;
    const value = raw.trim().replace(/^"|"$/g, '');
    if (comment) commented[key] = value;
    else active[key] = value;
  }
  return { active, commented };
}

const { active, commented } = parseEnv();
const exactSecrets = new Map();
const addSecret = (label, value) => {
  if (typeof value === 'string' && value.length >= 4 && !exactSecrets.has(value)) exactSecrets.set(value, label);
};
addSecret('X402_PRIVATE_KEY', active.X402_PRIVATE_KEY);
addSecret('X402_RECEIVER_PRIVATE_KEY', active.X402_RECEIVER_PRIVATE_KEY);
addSecret('DASHSCOPE_API_KEY', active.DASHSCOPE_API_KEY);
addSecret('DASHSCOPE_API_KEY (commented)', commented.DASHSCOPE_API_KEY);

const allowedHex = new Set([
  USDC,
  '0x0000000000000000000000000000000000000000',
  // Public Base Sepolia test wallets retained in the evidence.
  '0x15d312e112a882dF8c5DD6409A85476c6A2726b8',
  '0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC',
  '0x3De1568eE6C3dbB6791B2CBC734ae5E3a0befce8',
  '0xb16AeB673CA2c5b874dfB100f1F00475BBb7f830',
  // Recorded public testnet transactions.
  '0xe505df7f7dae8080473251c31be160243cdad739926cdba7067b1136988c5ebd',
  '0xdba31964bfb285d0339a858cad42920cb564530f6208dbf504e9655a17ad41c7',
  '0x30dba9397f313ae8d286fdd05d9dc4c161673e065874d20da95221b2036aa994',
  '0x26ef58f2f3e0f525ac2a7ca6546035c5344f97e24e82baa17d316be56955dc6e',
  '0xa89375e2448478c2eae12d7b9485a476e3fc4c2ab3dc25ad3779f38d941075e1',
  '0x77bd5d708ff1a40da0fc30f6e31cfbb427b2c298bc00239f1460d5a9292ac3fd',
  '0xc2b8481d6daf3a67ea21f233473dafcb8403655d60773d5437866a24775b3e5f',
  '0xe741d2030e64dd1ff565933102cf11f117292b14ce1cea89e113125cfe7d0e68',
  '0xf5940c37f163a83bd93fdd6f7a97534a2df089c616864c5ce266d64ee8e23607',
  '0x078b0a9fb8cdfc686e5993b6f0f6e6378bc899d48755d083a2cbec46d2ace353',
  '0x0656defb09ea122359d48934ddbd70f24a7cd5afb6c83bc3f5384a5e38065e68',
  '0x833f29c2365636c6546b915fa0d1bf66bca4cfc7a0baf54d14c988886d7317f7',
  '0x14e55a1112bcd8617a3e3a0d3ac217843845c4718b5de7abbe707713a2ce817a',
  '0x2a8e60be5733b95ed08ba3c137cf15826cd8b6fcbb80672cf45dffd912b006fe',
  '0xeee2901fa47b0e14ecc0a1681b504dd6aacb05fbdcd90b3d049a8a2bc616c76e',
  '0x4bfdea9d020360c496d6fe8de1409aeaf9a78bb9f4b3e916c77959fb085d8491',
  '0xf9bb1f858fd710eb7e08d1957ecf50a1f6b691e96e539d92bac55b8b13e2cc14',
  '0xeee2901f…c76e',
  '0x4bfdea9d…8491',
  '0xf9bb1f85…cc14',
  '0x036CbD…CF7e',
  '0x036C…CF7e',
  '252dd98dbf2aed2d8ab6521184084ee492ec59e533a387bd4b40739aa2d86897',
  '252dd98d…',
  'b1d24031155d0ceb4056671bb6e2df5af458c5cad44ba0c36d9b55071f807df9',
  'b1d24031155d…',
  'b1d24031…',
]);

const targets = [
  'README.md', 'MERGE.md', 'DEVLOG.md', 'DATA.md', 'MANDATE.md', 'STATE.md',
  'TEACHER_FEEDBACK_IMPLEMENTATION.md',
  'examples/mandate.example.json',
  'reports/README.md', 'reports/real-run-codes-prototype.md', 'reports/real-x402-codes-prototype.md',
  'reports/merged-live-acceptance.json', 'reports/merged-live-llm-acceptance.json', 'reports/transfer-scan.json',
  '../Interim_Presentation_Report.md', '../Interim_Presentation_Report_CN.md',
];
for (const name of ['reports/live-acceptance.json', 'reports/live-acceptance-hours.json']) targets.push(name);

let files = targets.filter(name => existsSync(path.resolve(root, name)));
const skippedDirs = new Set(['node_modules', '.git', 'data', 'fixtures', 'test', 'coverage']);
const skippedFiles = new Set([
  'package-lock.json', 'reports/test.log',
  'scripts/check-secrets.js', 'scripts/sanitize-public.js',
]);
const isScannable = name => /\.(md|json|js|ts|txt|yml|yaml|example)$/.test(name)
  && !/(^|\/)\.env($|\.)/.test(name)
  && !skippedFiles.has(name)
  && !name.endsWith('.log');
const walk = directory => {
  for (const entry of readdirSync(directory)) {
    if (skippedDirs.has(entry)) continue;
    const absolute = path.join(directory, entry);
    const stat = statSync(absolute);
    if (stat.isDirectory()) { walk(absolute); continue; }
    const relative = path.relative(root, absolute);
    if (isScannable(relative)) files.push(relative);
  }
};
walk(root);
files = [...new Set(files)];

if (staged) {
  try {
    const changed = execSync('git diff --cached --name-only', { cwd: root, encoding: 'utf8' })
      .split('\n').map(item => item.trim()).filter(Boolean);
    const bad = changed.filter(name => /(^|\/)\.env($|\.)/.test(name) && !name.endsWith('.env.example'));
    if (bad.length) {
      console.error('检查失败：.env 被暂存，禁止提交。');
      for (const name of bad) console.error(`- ${name}`);
      process.exitCode = 1;
    }
    const selected = new Set();
    for (const name of changed) {
      const direct = path.resolve(root, name);
      if (existsSync(direct)) selected.add(path.relative(root, direct));
      if (name.startsWith('codes/')) {
        const nested = path.resolve(root, name.slice('codes/'.length));
        if (existsSync(nested)) selected.add(path.relative(root, nested));
      }
    }
    files = files.filter(file => selected.has(file));
  } catch {
    // Not a git repository yet; scan the prepared public files.
  }
}

const findings = [];

try {
  const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').map(item => item.trim()).filter(Boolean);
  for (const name of tracked) {
    if (/(^|\/)\.env($|\.)/.test(name) && !name.endsWith('.env.example')) {
      findings.push({ file: name, line: 0, category: 'tracked .env file' });
    }
  }
} catch {
  // No git repository; the staged check below is the relevant guard.
}

const scanLine = (file, lineNumber, text) => {
  for (const [secret, label] of exactSecrets) {
    if (text.includes(secret)) findings.push({ file, line: lineNumber, category: label });
  }
  if (/sk-[A-Za-z0-9_-]{16,}/.test(text)) findings.push({ file, line: lineNumber, category: 'sk-like API key' });
  const isNonceField = /"nonce"\s*:/.test(text);
  if (!isNonceField) {
    for (const match of text.match(/0x[0-9a-fA-F]{64}/g) || []) {
      if (!allowedHex.has(match)) findings.push({ file, line: lineNumber, category: '64-hex value' });
    }
  }
  for (const match of text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || []) {
    if (!allowedHex.has(match)) findings.push({ file, line: lineNumber, category: '40-hex address' });
  }
  for (const match of text.match(/0x[0-9a-fA-F]{4,12}…[0-9a-fA-F]{4,12}/g) || []) {
    if (!allowedHex.has(match)) findings.push({ file, line: lineNumber, category: 'abbreviated hex' });
  }
};

for (const relative of files) {
  const file = path.resolve(root, relative);
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => scanLine(relative, index + 1, line));
}

if (findings.length) {
  console.error(`检查失败：发现 ${findings.length} 处可能的敏感信息。`);
  for (const item of findings) console.error(`- ${item.file}:${item.line} ${item.category}`);
  console.error('先运行 npm run sanitize，或手动替换为占位符。');
  process.exitCode = 1;
} else {
  console.log(`检查通过：${files.length} 个公开文件未发现私钥、API key 或未登记的钱包地址/交易哈希。`);
}
