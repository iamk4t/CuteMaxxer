function Install-CuteMaxxer {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $repo = if ($env:LMX_REPO) { $env:LMX_REPO } else { 'iamk4t/CuteMaxxer' }
  $asset = 'CuteMaxxer-Win64-Setup.exe'
  $ua = @{ 'User-Agent' = 'CuteMaxxer-installer' }

  Write-Host ''
  Write-Host '  CuteMaxxer' -ForegroundColor Magenta -NoNewline
  Write-Host '  fast local AI for 8 GB GPUs'
  Write-Host ''
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'CuteMaxxer needs 64-bit Windows 10 or 11.' }
  if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'CuteMaxxer needs Windows 10 or 11.' }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('lmx-install-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    if (-not $env:LMX_ZIP) {
      $setup = Join-Path $tmp $asset
      if ($env:LMX_SETUP) {
        Copy-Item -LiteralPath $env:LMX_SETUP -Destination $setup
        $want = ((Get-Content -LiteralPath "$($env:LMX_SETUP).sha256" -Raw).Trim() -split '\s+')[0]
      } else {
        $rel = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -Headers $ua
        $download = $rel.assets | Where-Object name -eq $asset | Select-Object -First 1
        if (-not $download) { throw "The latest release ($($rel.tag_name)) has no $asset." }
        $want = $download.digest -replace '^sha256:', ''
        if (-not $want) {
          $sidecar = $rel.assets | Where-Object name -eq "$asset.sha256" | Select-Object -First 1
          if ($sidecar) { $want = ((Invoke-WebRequest $sidecar.browser_download_url -Headers $ua -UseBasicParsing).Content.ToString().Trim() -split '\s+')[0] }
        }
        Write-Host "  Downloading CuteMaxxer $($rel.tag_name)..."
        Invoke-WebRequest $download.browser_download_url -OutFile $setup -Headers $ua -UseBasicParsing
      }
      if ($want -notmatch '^[0-9a-f]{64}$' -or (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $want) {
        throw 'The installer could not be verified against its SHA-256 checksum. Nothing was installed.'
      }
      $setupArgs = @('/CURRENTUSER', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
      if ($env:LMX_INSTALL_DIR) {
        $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:LMX_INSTALL_DIR)
        if ($dir -match '["\x00-\x1f]' -or $dir.TrimEnd('\') -eq [IO.Path]::GetPathRoot($dir).TrimEnd('\')) { throw 'LMX_INSTALL_DIR must point to a dedicated installation folder.' }
        $dir = $dir.TrimEnd('\')
        $setupArgs += "/DIR=`"$dir`""
      }
      if ($env:LMX_SHORTCUT_DIR) { $setupArgs += '/TASKS=!startmenu,!desktopicon' }
      $setupProcess = Start-Process -FilePath $setup -ArgumentList $setupArgs -PassThru -Wait
      if ($setupProcess.ExitCode -ne 0) { throw "CuteMaxxer Setup failed (exit code $($setupProcess.ExitCode))." }
      $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{C10785F4-6DC9-45B6-9B76-8EE554506F84}_is1'
      $dir = (Get-ItemProperty -LiteralPath $key -Name InstallLocation).InstallLocation
      $exe = Join-Path $dir 'CuteMaxxer.exe'
      if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Setup did not register a working CuteMaxxer installation.' }
      if ($env:LMX_SHORTCUT_DIR) { Add-CuteMaxxerShortcut $env:LMX_SHORTCUT_DIR $dir }
      Write-Host "  Installed to $dir"
      if (-not $env:LMX_NO_LAUNCH) { Start-Process -FilePath $exe -WorkingDirectory $dir }
      return
    }

    $dir = if ($env:LMX_INSTALL_DIR) { [IO.Path]::GetFullPath($env:LMX_INSTALL_DIR) } else { Join-Path $env:LOCALAPPDATA 'Programs\CuteMaxxerPortable' }
    if ((Test-Path -LiteralPath $dir) -and (Get-ChildItem -LiteralPath $dir -Force) -and
        (-not (Test-Path -LiteralPath (Join-Path $dir 'CuteMaxxer.exe') -PathType Leaf) -or
         (Test-Path -LiteralPath (Join-Path $dir 'LocalMaxxer.exe')) -or
         (Test-Path -LiteralPath (Join-Path $dir 'unins000.exe')))) {
      throw "The local ZIP needs an empty folder or an existing portable CuteMaxxer installation: $dir"
    }
    $zip = Join-Path $tmp 'CuteMaxxer-windows-x64.zip'
    $want = $null
    Copy-Item -LiteralPath $env:LMX_ZIP -Destination $zip
    if (Test-Path -LiteralPath "$($env:LMX_ZIP).sha256") { $want = ((Get-Content -LiteralPath "$($env:LMX_ZIP).sha256" -Raw).Trim() -split '\s+')[0] }
    Write-Host '  Using a local build.'
    if ($want) {
      $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want.ToLower()) { throw 'The download does not match its SHA-256 checksum. Nothing was installed.' }
      Write-Host '  Checksum verified.'
    } else {
      Write-Host '  This release has no published checksum, so it was not verified.' -ForegroundColor DarkGray
    }

    Write-Host '  Unpacking...'
    Expand-Archive $zip -DestinationPath (Join-Path $tmp 'x') -Force
    $src = Join-Path $tmp 'x\CuteMaxxer'
    if (-not (Test-Path (Join-Path $src 'CuteMaxxer.exe'))) { throw 'The download does not look like a CuteMaxxer build.' }

    $prefix = $dir.TrimEnd('\') + '\'
    $running = Get-Process CuteMaxxer, lmx-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) {
      Write-Host '  Closing the running CuteMaxxer...'
      $running | ForEach-Object { $_.CloseMainWindow() | Out-Null }
      Start-Sleep -Seconds 3
      $running | Where-Object { -not $_.HasExited } | Stop-Process -Force -ErrorAction SilentlyContinue
    }

    New-Item -ItemType Directory -Force $dir | Out-Null
    robocopy $src $dir /E /XD models /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying the files failed (robocopy code $LASTEXITCODE)." }
    $global:LASTEXITCODE = 0

    $exe = Join-Path $dir 'CuteMaxxer.exe'
    $places = if ($env:LMX_SHORTCUT_DIR) { @($env:LMX_SHORTCUT_DIR) } else { @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) }
    foreach ($p in $places) { Add-CuteMaxxerShortcut $p $dir 'CuteMaxxer Portable' }
    Write-Host '  Added CuteMaxxer to the Start menu and the desktop.'

    if (-not $env:LMX_SHORTCUT_DIR) {
      $ver = (Get-Content (Join-Path $dir 'resources\app\package.json') -Raw | ConvertFrom-Json).version
      $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CuteMaxxerPortable'
      New-Item -Path $key -Force | Out-Null
      $kb = [int]((Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
      $props = @{ DisplayName = 'CuteMaxxer'; DisplayVersion = $ver; Publisher = 'CuteMaxxer contributors'; InstallLocation = $dir; DisplayIcon = $ico; UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$dir\uninstall.ps1`"" }
      foreach ($k in $props.Keys) { Set-ItemProperty -Path $key -Name $k -Value $props[$k] }
      foreach ($k in 'NoModify', 'NoRepair') { New-ItemProperty -Path $key -Name $k -Value 1 -PropertyType DWord -Force | Out-Null }
      New-ItemProperty -Path $key -Name 'EstimatedSize' -Value $kb -PropertyType DWord -Force | Out-Null
    }

    Write-Host ''
    Write-Host "  Installed to $dir" -ForegroundColor Green
    Write-Host '  Uninstall any time from Settings > Apps.'
    Write-Host ''
    if (-not $env:LMX_NO_LAUNCH) {
      Write-Host '  Opening CuteMaxxer...'
      Start-Process $exe -WorkingDirectory $dir
    }
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
function Add-CuteMaxxerShortcut([string]$Folder, [string]$InstallDir, [string]$Name = 'CuteMaxxer') {
  New-Item -ItemType Directory -Force -Path $Folder | Out-Null
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut((Join-Path $Folder "$Name.lnk"))
  $link.TargetPath = Join-Path $InstallDir 'CuteMaxxer.exe'
  $link.WorkingDirectory = $InstallDir
  $link.IconLocation = "$(Join-Path $InstallDir 'resources\app\assets\icon.ico'),0"
  $link.Description = 'CuteMaxxer: fast local AI'
  $link.Save()
}
Install-CuteMaxxer
