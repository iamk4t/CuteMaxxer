$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$exe = Join-Path $dir 'CuteMaxxer.exe'
$pkgPath = Join-Path $dir 'resources\app\package.json'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf) -or
    -not (Test-Path -LiteralPath $pkgPath -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $dir 'LocalMaxxer.exe')) -or
    (Test-Path -LiteralPath (Join-Path $dir 'unins000.exe')) -or
    (Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json).productName -ne 'CuteMaxxer') {
  throw 'This is not a portable CuteMaxxer installation. For a Setup installation, uninstall from Windows Settings.'
}

$prefix = $dir.TrimEnd('\') + '\'
Get-Process CuteMaxxer, lmx-engine -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
  Stop-Process -Force

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  foreach ($name in 'CuteMaxxer Portable.lnk', 'CuteMaxxer.lnk') {
    $link = Join-Path $folder $name
    if ((Test-Path -LiteralPath $link) -and $shell.CreateShortcut($link).TargetPath -eq $exe) {
      Remove-Item -LiteralPath $link
    }
  }
}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CuteMaxxerPortable'
if ((Test-Path -LiteralPath $key) -and (Get-ItemProperty -LiteralPath $key).InstallLocation -eq $dir) {
  Remove-Item -LiteralPath $key
}
Set-Location -LiteralPath $env:TEMP
Remove-Item -LiteralPath $dir -Recurse -Force
Write-Host 'CuteMaxxer was removed. Chats, settings, and models were kept.'
