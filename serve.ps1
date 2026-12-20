#requires -Version 5.1
<#
  serve.ps1 — минимальный статический HTTP-сервер для этой карты.
  Нужен, чтобы открыть index.html на Android по Wi-Fi без Python и Node.

  Запуск (из папки с index.html):
      powershell -ExecutionPolicy Bypass -File .\serve.ps1
      powershell -ExecutionPolicy Bypass -File .\serve.ps1 -Port 8080

  Сервер слушает все сетевые интерфейсы компьютера и печатает адреса,
  которые нужно открыть в браузере телефона (тот же Wi-Fi).
  Остановить: Ctrl+C в окне сервера.
#>
param(
    [int]$Port = 8000,
    [string]$Root = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
$Root = [System.IO.Path]::GetFullPath($Root)
$sep = [System.IO.Path]::DirectorySeparatorChar

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.htm'  = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.webp' = 'image/webp'
    '.ico'  = 'image/x-icon'
    '.txt'  = 'text/plain; charset=utf-8'
    '.md'   = 'text/plain; charset=utf-8'
}

function Send-Response($stream, [int]$code, [string]$status, [string]$contentType, [byte[]]$body, [bool]$headOnly) {
    $header = "HTTP/1.1 $code $status`r`n" +
              "Content-Type: $contentType`r`n" +
              "Content-Length: $($body.Length)`r`n" +
              "Cache-Control: no-store`r`n" +
              "Connection: close`r`n`r`n"
    $hbytes = [System.Text.Encoding]::ASCII.GetBytes($header)
    $stream.Write($hbytes, 0, $hbytes.Length)
    if (-not $headOnly -and $body.Length -gt 0) {
        $stream.Write($body, 0, $body.Length)
    }
    $stream.Flush()
}

function Get-LanAddresses {
    try {
        return [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
            Where-Object {
                $_.OperationalStatus -eq 'Up' -and
                $_.NetworkInterfaceType -ne 'Loopback' -and
                $_.NetworkInterfaceType -ne 'Tunnel'
            } |
            ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
            Where-Object {
                $_.Address.AddressFamily -eq 'InterNetwork' -and
                $_.Address.IPAddressToString -notlike '169.254.*'
            } |
            ForEach-Object { $_.Address.IPAddressToString } |
            Select-Object -Unique
    } catch {
        return @()
    }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
try {
    $listener.Start()
} catch {
    Write-Host "Не удалось занять порт $Port. Возможно, он уже используется — попробуйте -Port 8080."
    Write-Host $_.Exception.Message
    exit 1
}

Write-Host "Карта доступна локально: http://localhost:$Port/"
foreach ($ip in (Get-LanAddresses)) {
    Write-Host "На телефоне (тот же Wi-Fi): http://${ip}:$Port/"
}
Write-Host "Остановить сервер: Ctrl+C"
Write-Host ""

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 5000
            $client.SendTimeout = 5000
            $stream = $client.GetStream()

            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 8192, $true)
            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrEmpty($requestLine)) { continue }
            while ($true) {
                $line = $reader.ReadLine()
                if ([string]::IsNullOrEmpty($line)) { break }
            }

            $parts = $requestLine -split ' '
            if ($parts.Count -lt 2) { continue }
            $method = $parts[0].ToUpperInvariant()
            $rawUrl = $parts[1]
            $headOnly = ($method -eq 'HEAD')

            if ($method -ne 'GET' -and $method -ne 'HEAD') {
                $body = [System.Text.Encoding]::UTF8.GetBytes('405 Method Not Allowed')
                Send-Response $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' $body $false
                continue
            }

            $path = $rawUrl.Split('?')[0].Split('#')[0]
            $path = [System.Uri]::UnescapeDataString($path)
            if ($path -eq '' -or $path -eq '/') { $path = '/index.html' }

            $full = [System.IO.Path]::GetFullPath((Join-Path $Root $path.TrimStart('/').Replace('/', $sep)))

            if (-not ($full.StartsWith($Root + $sep, [System.StringComparison]::OrdinalIgnoreCase) -or $full.Equals($Root, [System.StringComparison]::OrdinalIgnoreCase))) {
                $body = [System.Text.Encoding]::UTF8.GetBytes('403 Forbidden')
                Send-Response $stream 403 'Forbidden' 'text/plain; charset=utf-8' $body $headOnly
                continue
            }

            if (Test-Path -LiteralPath $full -PathType Container) {
                $full = Join-Path $full 'index.html'
            }

            if (Test-Path -LiteralPath $full -PathType Leaf) {
                $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
                $ct = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
                $bytes = [System.IO.File]::ReadAllBytes($full)
                Send-Response $stream 200 'OK' $ct $bytes $headOnly
                Write-Host ("200 GET {0}" -f $path)
            } else {
                $body = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
                Send-Response $stream 404 'Not Found' 'text/plain; charset=utf-8' $body $headOnly
                Write-Host ("404 GET {0}" -f $path)
            }
        } catch {
            # Обрыв соединения или таймаут — просто обслуживаем следующий запрос.
        } finally {
            try { if ($stream) { $stream.Close() } } catch {}
            try { $client.Close() } catch {}
        }
    }
} finally {
    try { $listener.Stop() } catch {}
    Write-Host "Сервер остановлен."
}
