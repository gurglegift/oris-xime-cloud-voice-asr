$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw '未找到 node 命令，请先安装 Node.js 18+。'
}

& node (Join-Path $PSScriptRoot 'setup-xipm.mjs') @args
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
