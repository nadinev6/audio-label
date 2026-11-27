$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$python = Join-Path $root "server\.venv\Scripts\python.exe"

if (-not (Test-Path -LiteralPath $python)) {
    Write-Error "Backend venv not found at $python. Setup: cd server; python -m venv .venv; pip install -r requirements.txt"
    exit 1
}

Push-Location (Join-Path $root "server")
try {
    & $python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
} finally {
    Pop-Location
}