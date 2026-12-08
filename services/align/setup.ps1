# services/align/setup.ps1
#
# 创建 services/align 专属 Python 3.11 venv（CPU torch），完全独立于
# D:\Soft\GPT-SoVITS 的 runtime，不修改其任何文件。
#
# 用法:
#   powershell -ExecutionPolicy Bypass -File services\align\setup.ps1
#   powershell -ExecutionPolicy Bypass -File services\align\setup.ps1 -Warmup
#
# 约束:
#   - 不装 GPU 版 torch（--torch-backend=cpu）
#   - 所有模型/缓存落到 D 盘（HF_HOME / TORCH_HOME / UV_PYTHON_INSTALL_DIR）
[CmdletBinding()]
param(
  [switch]$Warmup,
  [string]$CacheRoot = "D:\cache",
  # PyPI 镜像。本机直连 files.pythonhosted.org 会超时，默认走阿里云；
  # 换源：-IndexUrl https://pypi.tuna.tsinghua.edu.cn/simple/ 或设 ALIGN_PYPI_INDEX。
  [string]$IndexUrl = $(if ($env:ALIGN_PYPI_INDEX) { $env:ALIGN_PYPI_INDEX } else { "https://mirrors.aliyun.com/pypi/simple/" })
)

$ErrorActionPreference = "Continue"   # PS 5.1 下 native 命令写 stderr 不算失败，逐条查 exit code
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

# native 命令的 stderr 在 PS 5.1 会被包装成 NativeCommandError（红字）；
# 统一转成普通输出，失败只看 exit code。
function Invoke-Uv {
  param([string[]]$UvArgs, [string]$What)
  & uv @UvArgs 2>&1 | ForEach-Object {
    if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message }
    else { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { throw "$What 失败（exit $LASTEXITCODE）" }
}

function Invoke-Py {
  param([string]$Python, [string[]]$PyArgs, [string]$What)
  & $Python @PyArgs 2>&1 | ForEach-Object {
    if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message }
    else { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { throw "$What 失败（exit $LASTEXITCODE）" }
}

Write-Host "== services/align setup ==" -ForegroundColor Cyan
Write-Host "venv   : $here\.venv"
Write-Host "cache  : $CacheRoot (hf / torch / uv-python)"
Write-Host "index  : $IndexUrl"

# --- 1. 缓存目录（禁止模型落 C 盘） ---
$env:UV_PYTHON_INSTALL_DIR = Join-Path $CacheRoot "uv-python"
$env:HF_HOME               = Join-Path $CacheRoot "hf"
$env:HUGGINGFACE_HUB_CACHE = Join-Path $CacheRoot "hf\hub"
$env:TORCH_HOME            = Join-Path $CacheRoot "torch"
$env:NLTK_DATA             = Join-Path $CacheRoot "nltk"
# uv 缓存默认在 C 盘，venv 在仓库目录；跨盘无法 hardlink，显式 copy 避免每次警告。
$env:UV_LINK_MODE          = "copy"
# 本机直连 huggingface.co 超时，默认走镜像；要官方源就自己设 HF_ENDPOINT。
if (-not $env:HF_ENDPOINT) { $env:HF_ENDPOINT = "https://hf-mirror.com" }
foreach ($d in @($env:UV_PYTHON_INSTALL_DIR, $env:HF_HOME, $env:TORCH_HOME, $env:NLTK_DATA)) {
  New-Item -ItemType Directory -Force -Path $d | Out-Null
}

# --- 2. uv 检查 ---
$uv = Get-Command uv -ErrorAction SilentlyContinue
if (-not $uv) {
  throw "未找到 uv。请先安装: winget install astral-sh.uv（或 https://docs.astral.sh/uv/）"
}
Write-Host "uv     : $($uv.Source) ($(uv --version))"

# --- 3. Python 3.11（uv 管理，装到 D 盘） ---
Invoke-Uv -What "uv python install 3.11" -UvArgs @("python", "install", "3.11")

# --- 4. venv ---
$venv = Join-Path $here ".venv"
if (-not (Test-Path $venv)) {
  Invoke-Uv -What "uv venv" -UvArgs @("venv", $venv, "--python", "3.11")
}
$py = Join-Path $venv "Scripts\python.exe"
if (-not (Test-Path $py)) { throw "venv 创建后找不到 $py" }

# --- 5. 依赖（CPU torch） ---
# 不用 --torch-backend=cpu：它会把 torch* 指到 download.pytorch.org，本机不可达。
# Windows 版 PyPI wheel 本身就是 CPU 构建（torch.__version__ 为 2.8.0+cpu），
# 装完由第 6 步的 `cuda False` 自检兜底。
Invoke-Uv -What "依赖安装" -UvArgs @(
  "pip", "install",
  "--python", $py,
  "-r", (Join-Path $here "requirements.txt"),
  "--default-index", $IndexUrl
)

# --- 6. 自检 ---
Invoke-Py -Python $py -What "自检" -PyArgs @(
  "-c",
  "import sys, torch, whisperx, importlib.metadata as m; print('python', sys.version.split()[0]); print('torch', torch.__version__, 'cuda', torch.cuda.is_available()); print('whisperx', m.version('whisperx'))"
)

# --- 7. 可选：预热对齐模型（下载到 HF_HOME=D 盘） ---
if ($Warmup) {
  Push-Location $here
  try {
    Invoke-Py -Python $py -What "模型预热" -PyArgs @("-m", "align.warmup")
  } finally { Pop-Location }
}

Write-Host ""
Write-Host "OK. 启动 sidecar:" -ForegroundColor Green
Write-Host "  $py -m align.server --port 8787"
Write-Host "或一次性 CLI:"
Write-Host "  $py -m align.cli --wav <voice.wav> --segments <segments.json> --out <align.json>"

exit 0
