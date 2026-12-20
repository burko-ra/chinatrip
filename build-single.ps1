#requires -Version 5.1
<#
  build-single.ps1 — собирает один автономный HTML-файл (travel-map.html).

  В файл встраивается всё:
    - styles.css и app.js;
    - data.js и все файлы городов из папки data/*.js;
    - Leaflet 1.9.4 (JS + CSS) — скачивается один раз в .cache и вшивается,
      поэтому страница открывается и работает без интернета
      (тайлы карты и фото при этом всё равно грузятся из сети, если она есть);
    - с ключом -EmbedPhotos фото мест (превью 480px с Wikimedia Commons)
      скачиваются в .cache и вшиваются как base64 — тогда офлайн видны и фото.

  С -EmbedPhotos фото мест скачиваются и вшиваются как base64:
    - Wikimedia: пробуем превью 480px, а если Wikimedia такую ширину не отдаёт
      (сейчас отдаёт только часть стандартных, например 960px) — берём 960px;
    - Michelin Guide (Cloudimage): для фото из карточек Bib Gourmand берём
      вариант w=480&h=480 вместо w=1000&h=1000, чтобы файл не разрастался.

  Запуск:
      powershell -ExecutionPolicy Bypass -File .\build-single.ps1
      powershell -ExecutionPolicy Bypass -File .\build-single.ps1 -EmbedPhotos

  Результат: travel-map.html рядом со скриптом (или путь в -Output).
#>
param(
    [string]$Output = (Join-Path $PSScriptRoot 'travel-map.html'),
    [switch]$EmbedPhotos
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot

$traceFile = Join-Path $env:TEMP 'build-single-trace.txt'
if (Test-Path -LiteralPath $traceFile) { Remove-Item -LiteralPath $traceFile -Force -ErrorAction SilentlyContinue }
function Trace([string]$msg) {
    try {
        [IO.File]::AppendAllText($traceFile, ((Get-Date).ToString('HH:mm:ss') + ' ' + $msg + "`r`n"))
    } catch { }
}
$cacheRoot = Join-Path $root '.cache'
$leafletCache = Join-Path $cacheRoot 'leaflet-1.9.4'
$photoCache = Join-Path $cacheRoot 'photos'
$leafletCssUrl = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
$leafletJsUrl = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
$ua = 'travel-map-build/1.0 (personal offline travel map)'

# SRI-хэши из тегов в index.html — проверяем, что Leaflet скачан целиком и не подменён
$leafletSri = @{
    'leaflet.css' = 'p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='
    'leaflet.js'  = '20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

function Read-Utf8([string]$path) {
    return [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
}

function Write-Utf8([string]$path, [string]$text) {
    [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-Sri([string]$path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash([System.IO.File]::ReadAllBytes($path))
    } finally {
        $sha.Dispose()
    }
    return [Convert]::ToBase64String($hash)
}

function Get-Protected-Js([string]$js) {
    # чтобы содержимое не могло закрыть тег <script> раньше времени
    return ($js -replace '(?i)</script', '<\/script')
}

function Get-LeafletFile([string]$name, [string]$url) {
    New-Item -ItemType Directory -Force -Path $leafletCache | Out-Null
    $file = Join-Path $leafletCache $name
    $expected = $leafletSri[$name]

    if ((Test-Path -LiteralPath $file) -and ((Get-Sri $file) -eq $expected)) {
        return (Read-Utf8 $file)
    }

    Write-Host ("Скачиваю Leaflet: {0}" -f $url)
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file -TimeoutSec 60 -Headers @{ 'User-Agent' = $ua }
    } catch {
        Write-Host ("Не удалось скачать {0}: {1}" -f $url, $_.Exception.Message)
        Write-Host 'Нужен интернет только на время сборки — повторите запуск позже.'
        exit 1
    }

    $actual = Get-Sri $file
    if ($actual -ne $expected) {
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
        throw ("Контрольная сумма {0} не совпала с ожидаемой (получено {1})." -f $name, $actual)
    }
    return (Read-Utf8 $file)
}

function Get-EmbeddedPhoto([string[]]$urls, [string]$cacheDir) {
    foreach ($u in $urls) {
        if (-not $u) { continue }
        Trace ('photo try ' + $u)

        $sha1 = [System.Security.Cryptography.SHA1]::Create()
        try {
            $keyBytes = $sha1.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($u))
        } finally {
            $sha1.Dispose()
        }
        $key = ([BitConverter]::ToString($keyBytes) -replace '-', '').ToLowerInvariant()
        $file = Join-Path $cacheDir ($key + '.bin')

        if (-not (Test-Path -LiteralPath $file)) {
            try {
                Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $file -TimeoutSec 60 -Headers @{ 'User-Agent' = $ua }
            } catch {
                if (Test-Path -LiteralPath $file) {
                    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
                }
                continue
            }
        }

        $bytes = [System.IO.File]::ReadAllBytes($file)
        if ($bytes.Length -lt 500) { continue }  # похоже на страницу ошибки, а не на фото

        $mime = 'image/jpeg'
        if ($u -match '(?i)\.png(\?|$)') { $mime = 'image/png' }
        elseif ($u -match '(?i)\.webp(\?|$)') { $mime = 'image/webp' }
        elseif ($u -match '(?i)\.gif(\?|$)') { $mime = 'image/gif' }

        return ('data:' + $mime + ';base64,' + [Convert]::ToBase64String($bytes))
    }
    return $null
}

# ---------- Чтение исходников ----------

$indexPath = Join-Path $root 'index.html'
$dataDir = Join-Path $root 'data'
foreach ($needed in @($indexPath, (Join-Path $root 'data.js'), (Join-Path $root 'styles.css'), (Join-Path $root 'app.js'), $dataDir)) {
    if (-not (Test-Path -LiteralPath $needed)) {
        throw ("Не найден обязательный элемент проекта: {0}" -f $needed)
    }
}

$html = Read-Utf8 $indexPath
$appCss = Read-Utf8 (Join-Path $root 'styles.css')
$appJs = Read-Utf8 (Join-Path $root 'app.js')
Trace 'sources read'

# Leaflet (с проверкой SRI)
$leafletCss = Get-LeafletFile 'leaflet.css' $leafletCssUrl
$leafletJs = Get-LeafletFile 'leaflet.js' $leafletJsUrl
Trace 'leaflet ready'

# В leaflet.css есть ссылки на картинки images/*.png (контрол слоёв и дефолтный
# маркер) — в нашей карте они не используются, поэтому заменяем их на none,
# чтобы не было битых запросов в офлайне.
$leafletCss = $leafletCss -replace 'url\(images/[^)]*\)', 'none'
$leafletJs = $leafletJs -replace '(?m)^//# sourceMappingURL=.*$', ''

# Данные: data.js + все города из data/*.js по алфавиту
$dataParts = New-Object System.Collections.Generic.List[string]
$dataParts.Add((Read-Utf8 (Join-Path $root 'data.js')))
$cityFiles = @(Get-ChildItem -LiteralPath $dataDir -Filter '*.js' -File | Sort-Object Name)
foreach ($cityFile in $cityFiles) {
    $dataParts.Add(("/* --- {0} --- */" -f $cityFile.Name))
    $dataParts.Add((Read-Utf8 $cityFile.FullName))
}
$dataCombined = $dataParts -join "`r`n"
Trace ('data combined, files=' + $cityFiles.Count)

# ---------- Фото в base64 (необязательно) ----------

$embeddedCount = 0
$missedCount = 0

if ($EmbedPhotos) {
    New-Item -ItemType Directory -Force -Path $photoCache | Out-Null
    $photoBase = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/'
    $photoEvaluator = [System.Text.RegularExpressions.MatchEvaluator] {
        param($m)
        $rel = $m.Groups[1].Value
        $full = $photoBase + $rel
        $small = $full -replace '/960px-', '/480px-'
        $uri = Get-EmbeddedPhoto @($small, $full) $photoCache
        if ($uri) {
            $script:embeddedCount++
            return ("'" + $uri + "'")
        }
        $script:missedCount++
        return $m.Value
    }
    # data-файлы хранят фото как PHOTO + 'путь/960px-файл.jpg'
    Trace 'stage wikimedia start'
    $dataCombined = [regex]::Replace($dataCombined, "PHOTO\s*\+\s*'([^']+)'", $photoEvaluator)
    Trace ('stage wikimedia done ' + $embeddedCount)
    Write-Host ('  фото (Wikimedia): встроено ' + $embeddedCount)

    $urlEvaluator = [System.Text.RegularExpressions.MatchEvaluator] {
        param($m)
        # сам префикс PHOTO ('…/thumb/') — не ссылка на файл
        if ($m.Value.EndsWith('/')) { return $m.Value }
        $uri = Get-EmbeddedPhoto @($m.Value) $photoCache
        if ($uri) {
            $script:embeddedCount++
            return $uri
        }
        $script:missedCount++
        return $m.Value
    }
    # а также прямые ссылки, если город задаёт photo полным URL
    $dataCombined = [regex]::Replace($dataCombined, 'https://thumb\.wikimedia\.org/[^\s''"]+', $urlEvaluator)

    # фото заведений Michelin: photo: 'https://…' (для Cloudimage пробуем превью 480px)
    $photoFieldEvaluator = [System.Text.RegularExpressions.MatchEvaluator] {
        param($m)
        $orig = $m.Groups[1].Value
        $small = $orig -replace 'w=1000&h=1000', 'w=480&h=480'
        $uri = Get-EmbeddedPhoto @($small, $orig) $photoCache
        if ($uri) {
            $script:embeddedCount++
            return ("photo: '" + $uri + "'")
        }
        $script:missedCount++
        return $m.Value
    }
    Trace 'stage photo-field start'
    $dataCombined = [regex]::Replace($dataCombined, "photo:\s*'((?:https?:)//[^']+)'", $photoFieldEvaluator)
    Trace ('stage photo-field done ' + $embeddedCount)
    Write-Host ('  фото (прямые URL): встроено всего ' + $embeddedCount)
}

# ---------- Сборка HTML ----------

$dataPlaceholder = '<!--@@DATA@@-->'

$html = $html.Replace('<script src="data.js"></script>', $dataPlaceholder)
$html = [regex]::Replace($html, '(?m)^[ \t]*<script src="data/[^"]+"></script>\r?\n', '')
$html = $html.Replace('<script src="app.js"></script>',
    "<script id=`"app-js`">`r`n" + (Get-Protected-Js $appJs) + "`r`n</script>")

$cssEvaluator = [System.Text.RegularExpressions.MatchEvaluator] {
    param($m)
    return ("<style id=`"leaflet-css`">`r`n" + $leafletCss + "`r`n</style>")
}
$html = [regex]::Replace(
    $html,
    '(?s)<link\s+rel="stylesheet"\s+href="https://unpkg\.com/leaflet@1\.9\.4/dist/leaflet\.css"[^>]*?/>',
    $cssEvaluator)

$jsEvaluator = [System.Text.RegularExpressions.MatchEvaluator] {
    param($m)
    return ("<script id=`"leaflet-js`">`r`n" + (Get-Protected-Js $leafletJs) + "`r`n</script>")
}
$html = [regex]::Replace(
    $html,
    '(?s)<script\s+src="https://unpkg\.com/leaflet@1\.9\.4/dist/leaflet\.js"[^>]*?>\s*</script>',
    $jsEvaluator)

# preconnect больше не нужен — внешних подключений в файле нет
$html = [regex]::Replace($html, '(?m)^[ \t]*<link rel="preconnect"[^>]*>\r?\n', '')

$html = $html.Replace('<link rel="stylesheet" href="styles.css" />',
    "<style id=`"app-css`">`r`n" + $appCss + "`r`n</style>")

$html = $html.Replace($dataPlaceholder,
    "<script id=`"data-js`">`r`n" + (Get-Protected-Js $dataCombined) + "`r`n</script>")

$stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm')
$html = $html.Replace('<head>',
    "<head>`r`n  <!-- Собрано build-single.ps1 ${stamp}: styles.css, data.js, data/*.js, app.js и Leaflet встроены в файл. -->")

# ---------- Проверки и запись ----------

$problems = @()
foreach ($marker in @('src="data.js"', 'src="app.js"', 'src="data/', 'href="styles.css"', 'unpkg.com/leaflet')) {
    if ($html.Contains($marker)) { $problems.Add($marker) }
}
if ($problems.Count -gt 0) {
    Write-Host ("Внимание: в итоговом файле остались внешние ссылки на исходники: {0}" -f ($problems -join ', '))
}

Write-Utf8 $Output $html

$sizeKb = [Math]::Round(((Get-Item -LiteralPath $Output).Length / 1KB), 1)
Write-Host ''
Write-Host ("Готово: {0}" -f $Output)
Write-Host ("Размер: {0} КБ; файлов городов: {1}" -f $sizeKb, $cityFiles.Count)
if ($EmbedPhotos) {
    Write-Host ("Фото встроено: {0}, не удалось скачать: {1}" -f $embeddedCount, $missedCount)
} else {
    Write-Host 'Фото оставлены ссылками на Wikimedia Commons (запустите с -EmbedPhotos, чтобы вшить их в файл).'
}

