import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(path.join(root, 'test'))
  .filter(name => name.endsWith('.test.js'))
  .sort()
  .map(name => path.join('test', name));
mkdirSync(path.join(root, 'reports'), { recursive: true });
const logPath = path.join(root, 'reports', 'test.log');
const log = createWriteStream(logPath);
const startedAt = new Date().toISOString();
log.write(`# 中文说明：本文件是自动化测试原始日志；英文测试名来自代码中的稳定测试标识，末尾 exit 0 且 fail 0 表示全部通过。\n# test run ${startedAt}\n# command: node --test ${files.join(' ')}\n\n`);

const child = spawn(process.execPath, ['--test', ...files], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', chunk => {
    process.stdout.write(chunk);
    log.write(chunk);
  });
}
child.on('close', code => {
  log.write(`\n# exit ${code} at ${new Date().toISOString()}\n`);
  log.end(() => { process.exitCode = code ?? 1; });
});
