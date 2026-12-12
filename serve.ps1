# Field PDF Reader - tiny local web server built into Windows PowerShell. Only reachable from this computer.
# It only READS files from its own folder (safe in Program Files). It never writes anything.
#   -AutoStop : used by the installed shortcuts. The server closes by itself when no browser tab has
#               checked in for -IdleMinutes (default 15), so nothing keeps running after you are done.
param([int]$Port = 8765, [switch]$AutoStop, [double]$IdleMinutes = 15)
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootSep = $root.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$url = "http://localhost:$Port/"
$types = @{ '.html'='text/html; charset=utf-8'; '.js'='text/javascript'; '.mjs'='text/javascript'; '.css'='text/css';
  '.wasm'='application/wasm'; '.json'='application/json'; '.gz'='application/octet-stream'; '.png'='image/png';
  '.svg'='image/svg+xml'; '.ico'='image/x-icon'; '.txt'='text/plain'; '.bcmap'='application/octet-stream';
  '.pfb'='application/octet-stream'; '.ttf'='font/ttf' }
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($url)
try { $listener.Start() } catch {
  # already running (another window or shortcut started it): just open the browser on it
  Write-Host "Port $Port is already in use - the reader is probably already running. Opening it."
  if (-not $env:FPR_NO_BROWSER) { Start-Process $url }
  Start-Sleep 2; exit
}
Write-Host "Field PDF Reader running at $url"
if ($AutoStop) { Write-Host "It closes by itself after $IdleMinutes minutes with no browser tab open." }
else { Write-Host "Leave this window open while you use it. Close it to stop." }
if (-not $env:FPR_NO_BROWSER) { Start-Process $url }
$lastSeen = [DateTime]::UtcNow
$pending = $listener.GetContextAsync()
while ($listener.IsListening) {
  if (-not $pending.Wait(5000)) {
    if ($AutoStop -and (([DateTime]::UtcNow - $lastSeen).TotalMinutes -ge $IdleMinutes)) { break }
    continue
  }
  $ctx = $pending.Result
  $pending = $listener.GetContextAsync()
  $lastSeen = [DateTime]::UtcNow
  $res = $ctx.Response
  try {
    $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
    if ($rel -eq '__ping') { $res.StatusCode = 204 }       # the page checks in every few seconds while a tab is open
    else {
      if ($rel -eq '') { $rel = 'index.html' }
      $file = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $rel))
      if ($file.StartsWith($rootSep, [StringComparison]::OrdinalIgnoreCase) -and [IO.File]::Exists($file)) {
        $ext = [IO.Path]::GetExtension($file).ToLower()
        $res.ContentType = $(if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' })
        $res.Headers.Add('Cache-Control', 'no-cache')
        $bytes = [IO.File]::ReadAllBytes($file)
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      } else { $res.StatusCode = 404 }
    }
  } catch { } finally { try { $res.Close() } catch { } }
}
try { $listener.Stop() } catch { }
