#requires -Version 5.1
<#
  tunnel.ps1 — поднимает карту на компьютере и открывает к ней HTTPS-доступ
  через быстрый туннель Cloudflare (cloudflared, адрес вида
  https://xxxx.trycloudflare.com).

  Зачем: браузеры разрешают геолокацию (GPS) только на HTTPS-страницах или
  локальных file://. По http://192.168.x.x геолокация блокируется, а при
  открытии файла из «Загрузок» Android даёт content:// — тоже небезопасный
  контекст. Этот скрипт печатает настоящую https://-ссылку с валидным
  сертификатом: откройте её в Chrome на телефоне — появится запрос
  «Разрешить доступ к местоположению».

  Как работает:
    1. при первом запуске скачивает cloudflared.exe (~56 МБ) в .cache\cloudflared;
    2. поднимает локальный сервер serve.ps1 на выбранном порту;
    3. открывает https-туннель и печатает ссылку для телефона.

  Пока скрипт запущен, компьютер должен быть включён и в сети; телефон может
  быть на мобильном интернете (не обязательно в той же Wi-Fi).

  Запуск:
      powershell -ExecutionPolicy Bypass -File .\tunnel.ps1
      powershell -ExecutionPolicy Bypass -File .\tunnel.ps1 -Port 8080

  Остановить: Ctrl+C в окне (сервер и туннель закроются).
#>
param(
    [int]$Port = 8000,
    [string]$Root = $PSScriptRoot
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$tmp = $env:TEMP
$serveScript = Join-Path $Root 'serve.ps1'
$cfDir = Join-Path $Root '.cache\cloudflared'
$cfExe = Join-Path $cfDir 'cloudflared.exe'
$cfUrl = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'

If (-not (Test-Path -LiteralPath $serveScript)) {
    Write-Host ("Не найден serve.ps1 рядом со скриптом: {0}" -f $serveScript)
    exit 1
}

If (-not (Test-Path -LiteralPath $cfExe)) {
    New-Item -ItemType Directory -Force -Path $cfDir | Out-Null
    Write-Host 'Первый запуск: скачиваю cloudflared.exe (~56 МБ)…'
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $cfUrl -OutFile $cfExe -TimeoutSec 600 -Headers @{ 'User-Agent' = 'Mozilla/5.0' }
    } catch {
        Write-Host ("Не удалось скачать cloudflared: {0}" -f $_.Exception.Message)
        Write-Host 'Проверьте интернет или опубликуйте файл на HTTPS-хостинге (Netlify Drop / GitHub Pages, см. README).'
        exit 1
    }
}

If (-not (Test-Path -LiteralPath $cfExe) -or ((Get-Item -LiteralPath $cfExe).Length -lt 20000000)) {
    Write-Host 'Файл cloudflared.exe повреждён или скачан не полностью — удалите .cache\cloudflared и повторите.'
    exit 1
}

$outLog = Join-Path $tmp 'tunnel-cf.out.log'
$errLog = Join-Path $tmp 'tunnel-cf.err.log'
$srvLog = Join-Path $tmp 'tunnel-serve.log'
foreach ($f in $outLog, $errLog, $srvLog) {
    if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
}

$srv = $null
$cf = $null

function Get-TunnelUrl {
    param([string]$outLog, [string]$errLog)
    $text = ''
    foreach ($f in @($outLog, $errLog)) {
        if (Test-Path -LiteralPath $f) {
            try { $text += (Get-Content -LiteralPath $f -Raw -ErrorAction SilentlyContinue) } catch { }
        }
    }
    $m = [regex]::Match($text, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($m.Success) { return $m.Value }
    return $null
}

try {
    Write-Host ("Запускаю локальный сервер на порту {0}…" -f $Port)
    $srv = Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $serveScript, '-Port', $Port -PassThru -WindowStyle Hidden -RedirectStandardOutput $srvLog

    $ready = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { $ready = $true; break }
    }
    If (-not $ready) { throw ("Локальный сервер не поднялся на порту {0} (порт занят?)." -f $Port) }

    $url = $null
    $attempts = @(
        @('tunnel', '--no-autoupdate', '--url', ("http://localhost:{0}" -f $Port)),
        @('tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', ("http://localhost:{0}" -f $Port))
    )
    foreach ($attempt in $attempts) {
        Write-Host 'Поднимаю HTTPS-туннель Cloudflare…'
        foreach ($f in $outLog, $errLog) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue } }
        $cf = Start-Process -FilePath $cfExe -ArgumentList $attempt -PassThru -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog

        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep -Milliseconds 500
            $url = Get-TunnelUrl $outLog $errLog
            if ($url) { break }
            if ($cf.HasExited) { break }
        }
        if ($url) { break }
        if (-not $cf.HasExited) { try { Stop-Process -Id $cf.Id -Force -ErrorAction SilentlyContinue } catch { } }
        $cf = $null
    }

    If (-not $url) {
        Write-Host 'Не удалось получить https-адрес от Cloudflare. Последние строки журнала:'
        if (Test-Path -LiteralPath $errLog) { Get-Content -LiteralPath $errLog -ErrorAction SilentlyContinue | Select-Object -Last 12 }
        throw 'Туннель не поднялся.'
    }

    Write-Host ''
    Write-Host '============================================================'
    Write-Host '  Карта доступна по HTTPS-ссылке (откройте в Chrome на телефоне):'
    Write-Host ("  {0}" -f $url)
    Write-Host '============================================================'
    Write-Host 'На телефоне: ссылка → меню ⋮ → «Добавить на главный экран».'
    Write-Host 'При нажатии кнопки-«прицела» браузер запросит доступ к геолокации — разрешите.'
    Write-Host 'Ссылка живёт, пока запущен этот скрипт и компьютер в сети; при перезапуске адрес будет новый.'
    Write-Host 'Остановить: Ctrl+C в этом окне.'
    Write-Host ''

    while ($true) {
        Start-Sleep -Seconds 2
        if ($cf.HasExited) {
            Write-Host 'Туннель закрылся (cloudflared завершился). Перезапустите скрипт, если нужна новая ссылка.'
            break
        }
    }
} catch {
    Write-Host ''
    Write-Host ("Ошибка: {0}" -f $_.Exception.Message)
} finally {
    foreach ($p in @($cf, $srv)) {
        if ($p -and -not $p.HasExited) {
            try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { }
        }
    }
}
