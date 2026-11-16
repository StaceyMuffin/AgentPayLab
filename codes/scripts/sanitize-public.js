import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

function parseEnv() {
  if (!existsSync(envPath)) return {};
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
const replacements = [];
const add = (placeholder, value) => {
  if (typeof value === 'string' && value.length >= 4 && !replacements.some(item => item.value === value)) {
    replacements.push({ placeholder, value });
  }
};

add('<PAY_TO_ADDRESS>', active.X402_PAY_TO);
add('<PRIVATE_KEY_REDACTED>', active.X402_PRIVATE_KEY);
add('<PRIVATE_KEY_REDACTED>', active.X402_RECEIVER_PRIVATE_KEY);
add('<API_KEY_REDACTED>', active.DASHSCOPE_API_KEY);
add('<API_KEY_REDACTED>', commented.DASHSCOPE_API_KEY);
if (active.X402_PRIVATE_KEY) {
  try { add('<PAYER_ADDRESS>', privateKeyToAccount(active.X402_PRIVATE_KEY).address); } catch { /* invalid key; skip */ }
}
if (active.X402_RECEIVER_PRIVATE_KEY) {
  try { add('<PAY_TO_ADDRESS>', privateKeyToAccount(active.X402_RECEIVER_PRIVATE_KEY).address); } catch { /* skip */ }
}

const allowed = [
  USDC,
  '0x036CbD…CF7e',
  '0x036C…CF7e',
  '252dd98dbf2aed2d8ab6521184084ee492ec59e533a387bd4b40739aa2d86897',
  '252dd98d…',
  'b1d24031155d0ceb4056671bb6e2df5af458c5cad44ba0c36d9b55071f807df9',
  'b1d24031155d…',
  'b1d24031…',
];

const targets = [
  'README.md', 'MERGE.md', 'DEVLOG.md', 'DATA.md', 'MANDATE.md', 'STATE.md',
  'TEACHER_FEEDBACK_IMPLEMENTATION.md',
  'examples/mandate.example.json',
  'reports/README.md', 'reports/real-run-codes-prototype.md', 'reports/real-x402-codes-prototype.md',
  'reports/merged-live-acceptance.json', 'reports/merged-live-llm-acceptance.json', 'reports/transfer-scan.json',
  '../Interim_Presentation_Report.md', '../Interim_Presentation_Report_CN.md',
];
for (const name of ['reports/live-acceptance.json', 'reports/live-acceptance-hours.json']) targets.push(name);

function sanitize(text) {
  const protectedTokens = [];
  let output = text;
  for (const token of allowed) {
    if (!token) continue;
    while (output.includes(token)) {
      const sentinel = `\u0000PROTECTED_${protectedTokens.length}\u0000`;
      output = output.replace(token, sentinel);
      protectedTokens.push({ sentinel, token });
    }
  }

  // Known wallet forms, including the abbreviated forms used in reports.
  output = output.replace(/0x15d312[eE][0-9a-fA-F]*…26b8/g, '<PAYER_ADDRESS>');
  output = output.replace(/0x15d3[0-9a-fA-F]*…26b8/g, '<PAYER_ADDRESS>');
  output = output.replace(/0x2fe546[Aa][0-9a-fA-F]*…c9dC/g, '<PAY_TO_ADDRESS>');
  output = output.replace(/0x2fe5[0-9a-fA-F]*…c9dC/g, '<PAY_TO_ADDRESS>');

  for (const { placeholder, value } of replacements) {
    output = output.split(value).join(placeholder);
  }

  // Basescan links should not retain a transaction hash.
  output = output.replace(/https:\/\/sepolia\.basescan\.org\/tx\/0x[0-9a-fA-F]{64}/g, '<EXPLORER_URL>');

  // Full 64-hex values are transaction hashes, nonces, or private keys.
  output = output.replace(/0x[0-9a-fA-F]{64}/g, '<TX_HASH_REDACTED>');
  // Full 40-hex values are wallet addresses other than the whitelisted USDC contract.
  output = output.replace(/0x[0-9a-fA-F]{40}/g, '<ADDRESS_REDACTED>');
  // Abbreviated hashes/addresses with an ellipsis.
  output = output.replace(/0x[0-9a-fA-F]{4,12}…[0-9a-fA-F]{4,12}/g, '<REDACTED_HEX>');
  // API keys in text.
  output = output.replace(/sk-[A-Za-z0-9_-]{16,}/g, '<API_KEY_REDACTED>');

  for (const { sentinel, token } of protectedTokens.reverse()) {
    output = output.replace(sentinel, token);
  }
  return output;
}

const changed = [];
const backupRoot = path.join(root, 'data', `sanitize-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
let backedUp = false;
for (const relative of targets) {
  const file = path.resolve(root, relative);
  if (!existsSync(file) || !statSync(file).isFile()) continue;
  const before = readFileSync(file, 'utf8');
  const after = sanitize(before);
  if (after === before) continue;
  if (!backedUp) { mkdirSync(backupRoot, { recursive: true }); backedUp = true; }
  const backup = path.join(backupRoot, relative.replace(/^\.\.\//, 'root-').replaceAll('/', '__'));
  mkdirSync(path.dirname(backup), { recursive: true });
  copyFileSync(file, backup);
  writeFileSync(file, after);
  changed.push(relative);
}

console.log(changed.length
  ? `已脱敏 ${changed.length} 个文件；原始副本在 ${path.relative(root, backupRoot)}/（data/ 已 gitignore）。`
  : '没有需要脱敏的文件。');
for (const file of changed) console.log(`- ${file}`);
