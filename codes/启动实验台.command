#!/bin/zsh
cd "${0:A:h}"
if ! command -v node >/dev/null 2>&1; then
  for candidate in "$HOME"/.nvm/versions/node/v22*/bin(N/); do
    export PATH="$candidate:$PATH"
  done
fi
if ! command -v node >/dev/null 2>&1; then
  print '请先安装 Node.js 22.13 或更新版本，然后运行 npm install 和 npm start。'
  read '?按回车退出'
  exit 1
fi
if [[ ! -d node_modules ]]; then
  print '首次运行请在此目录执行 npm install。'
  read '?按回车退出'
  exit 1
fi
print '实验台启动后，在浏览器打开终端显示的 Local 地址。按 Control+C 停止。'
node --env-file-if-exists=.env scripts/start-lab.js
