param(
    [Parameter(Mandatory)][string]$Worktree,
    [Parameter(Mandatory)][string]$Scratch,
    [Parameter(Mandatory)][ValidatePattern('^\d{4}_\d{2}_\d{2}_\d{2}_\d{2}$')][string]$RunId,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDir,
    [string]$BuildKey,
    [string]$MainSha,
    [ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$LinuxImageId,
    [System.Collections.IDictionary]$PublicConfig,
    [switch]$Rebuild
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'git.ps1')
. (Join-Path $PSScriptRoot 'progress.ps1')
. (Join-Path $PSScriptRoot 'tooling.ps1')
. (Join-Path $PSScriptRoot 'checkpoints.ps1')
. (Join-Path $PSScriptRoot 'public-config.ps1')
. (Join-Path $PSScriptRoot 'linux-cache.ps1')
Assert-Clean $Worktree
$BuildSha = (git -C $Worktree rev-parse HEAD).Trim()
if (!$PublicConfig) { $PublicConfig = Get-T3ConnectPublicConfig -Worktree $Worktree }
if (!$LinuxImageId) { $LinuxImageId = Get-LinuxBuildImage -Worktree $Worktree }
if (!$BuildKey) { $BuildKey = Get-CustomBuildKey -Stage installer -BuildSha $BuildSha -MainSha $MainSha -Version $Version -RunId $RunId -PublicConfig $PublicConfig -ToolchainIdentity $LinuxImageId }
$LinuxKey = Get-CustomBuildKey -Stage linux -BuildSha $BuildSha -MainSha $MainSha -Version $Version -RunId $RunId -PublicConfig $PublicConfig -ToolchainIdentity $LinuxImageId
$ConnectArgs = @($PublicConfig.Keys | Sort-Object | ForEach-Object { '--env'; "$_=$($PublicConfig[$_])" })
$SourceTar = Join-Path $Scratch "source-$BuildSha.tar"
$Client = Join-Path $Worktree 'apps/server/dist/client'
if (!(Test-Path (Join-Path $Client 'index.html'))) { throw 'Build desktop/server/web first' }
$Config = Get-Content (Join-Path $Worktree 'apps/server/vite.config.ts') -Raw
$SeaNode = [regex]::Match($Config, 'const SEA_NODE_VERSION = ["'']([^"'']+)["'']').Groups[1].Value
if (!$SeaNode -and $Config -match 'const\s+cliNodeVersion\s*=\s*rootPackageJson\.engines\.node\s*;' -and
    $Config -match '\bnodeVersion\s*:\s*cliNodeVersion\b') {
    $SeaNode = (Get-Content (Join-Path $Worktree 'package.json') -Raw | ConvertFrom-Json).engines.node
}
if ($SeaNode -notmatch '^\d+\.\d+\.\d+$') { throw 'Inspect current SEA Node configuration' }
Push-Location $Worktree
try { $VpVersion = (node -p "require('vite-plus/package.json').version").Trim() }
finally { Pop-Location }
if ($VpVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected Vite+ version' }
$CacheNamespace = Get-LinuxCacheNamespace -Worktree $Worktree
$LinuxInputs = Get-LinuxBuildInputs -ImageId $LinuxImageId -SeaNode $SeaNode -VpVersion $VpVersion -CacheNamespace $CacheNamespace
Push-Location (Join-Path $Worktree 'scripts')
try {
    node --input-type=module -e 'import * as E from "effect/Effect"; import * as N from "@effect/platform-node/NodeServices"; import { preflightWindowsDesktopBuild as check } from "./build-desktop-artifact.ts"; await E.runPromise(check({arch:"x64",bundlesWslRuntime:true}).pipe(E.scoped,E.provide(N.layer)));'
} finally { Pop-Location }
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$OutputDir = (Resolve-Path $OutputDir).Path
git -C $Worktree archive --format=tar "--output=$SourceTar" $BuildSha
$Name = "t3-as-custom-$($RunId.Replace('_', '-'))"
$Archive = Join-Path $OutputDir "t3-$Version-linux-x64.tar.gz"
$Installer = Join-Path $OutputDir "T3-Code-$Version-x64.exe"
$LinuxScript = Join-Path $PSScriptRoot 'linux-build.sh'
$Existing = docker ps --all --filter "name=^/$Name$" --format '{{.ID}}'
if ($Existing) {
    $State = (docker inspect --format '{{.State.Status}}' $Name).Trim()
    if ($State -notin @('exited', 'created')) { throw "Build container is $State; inspect $Name before retrying" }
    $ContainerEnv = docker inspect --format '{{json .Config.Env}}' $Name | ConvertFrom-Json
    if ($ContainerEnv -notcontains "BUILD_SHA=$BuildSha" -or $ContainerEnv -notcontains "BUILD_VERSION=$Version") {
        throw 'Existing container belongs to different build inputs; choose a new run ID'
    }
    foreach ($Key in $PublicConfig.Keys) {
        if ($ContainerEnv -cnotcontains "${Key}=$($PublicConfig[$Key])") { throw 'Existing container has different T3 Connect configuration; choose a new run ID' }
    }
    $ContainerImage = (docker inspect --format '{{.Image}}' $Name).Trim()
    if ($ContainerImage -cne $LinuxImageId -or $ContainerEnv -cnotcontains "LINUX_BUILD_INPUTS=$LinuxInputs" -or
        $ContainerEnv -cnotcontains "SEA_NODE_VERSION=$SeaNode" -or $ContainerEnv -cnotcontains "VITE_PLUS_VERSION=$VpVersion" -or
        $ContainerEnv -cnotcontains "LINUX_CACHE_NAMESPACE=$CacheNamespace") {
        throw 'Existing container has different Linux helper/tooling inputs; see references/caching.md#recover-a-retained-container to reset this run safely, then retry Build'
    }
}
$RebuildFile = Join-Path $Scratch "linux-rebuild-$RunId.txt"
[IO.File]::WriteAllText($RebuildFile, $(if ($Rebuild) { '1' } else { '0' }))
if (!$Rebuild -and (Test-BuildCheckpoint -Scratch $Scratch -Name linux -Key $LinuxKey -Files @($Archive))) {
    Write-Host 'Reusing verified Linux archive'
} elseif ($Existing) {
    Clear-BuildCheckpoint -Scratch $Scratch -Name linux
    Invoke-BuildStep -Label 'Linux runtime (resume cached container)' -Action {
        docker start --attach $Name 2>&1 | Tee-Object (Join-Path $Scratch 'linux-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'Linux container failed' }
    }
} else {
    Clear-BuildCheckpoint -Scratch $Scratch -Name linux
    Invoke-BuildStep -Label 'Linux runtime (shared tools, package and Cargo caches)' -Action {
        docker run --name $Name --platform linux/amd64 `
        --env "BUILD_VERSION=$Version" --env "BUILD_SHA=$BuildSha" `
        --env "SEA_NODE_VERSION=$SeaNode" --env "VITE_PLUS_VERSION=$VpVersion" `
        --env "LINUX_BUILD_INPUTS=$LinuxInputs" --env "LINUX_CACHE_NAMESPACE=$CacheNamespace" `
        @ConnectArgs `
        --mount "type=volume,source=$Name,target=/build" `
        --mount 'type=volume,source=t3-as-custom-linux-cache,target=/cache' `
        --mount "type=bind,source=$SourceTar,target=/input/source.tar,readonly" `
        --mount "type=bind,source=$LinuxScript,target=/input/build.sh,readonly" `
        --mount "type=bind,source=$RebuildFile,target=/input/rebuild,readonly" `
        --mount "type=bind,source=$Client,target=/input/client,readonly" `
        --mount "type=bind,source=$OutputDir,target=/out" `
        $LinuxImageId bash /input/build.sh 2>&1 | Tee-Object (Join-Path $Scratch 'linux-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'Linux container failed' }
    }
}
if (!(Test-Path $Archive)) { throw 'Linux archive missing' }
if ((git -C $Worktree rev-parse HEAD).Trim() -ne $BuildSha) { throw 'Source changed during Linux build' }
Assert-Clean $Worktree
Save-BuildCheckpoint -Scratch $Scratch -Name linux -Key $LinuxKey -Files @($Archive)
if (!$Rebuild -and (Test-BuildCheckpoint -Scratch $Scratch -Name installer -Key $BuildKey -Files @($Archive, $Installer))) {
    Write-Host 'Reusing verified Windows installer'
    return
}
Clear-BuildCheckpoint -Scratch $Scratch -Name installer
$CacheDir = Get-BuildCacheDirectory -Worktree $Worktree
$ReuseResourceMonitor = $false
$ResourceMonitorManifest = Join-Path $Worktree 'native/resource-monitor/Cargo.toml'
$DesktopArtifactScript = Join-Path $Worktree 'scripts/build-desktop-artifact.ts'
Push-Location $Worktree
$PreviousStoreDir = [Environment]::GetEnvironmentVariable('npm_config_store_dir', 'Process')
$PreviousReuseResourceMonitor = [Environment]::GetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', 'Process')
try {
    if ($IsWindows -and (Test-Path -LiteralPath $ResourceMonitorManifest -PathType Leaf) -and
        (Test-Path -LiteralPath $DesktopArtifactScript -PathType Leaf) -and
        (Get-Content -LiteralPath $DesktopArtifactScript -Raw) -match 'T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR') {
        Invoke-BuildStep -Label 'Windows resource monitor (shared Cargo cache)' -Action {
            $RustTarget = 'x86_64-pc-windows-msvc'
            $CompilerInfo = ((rustc -vV) -join "`n") + "`n$RustTarget"
            $CompilerHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($CompilerInfo))).ToLowerInvariant()
            $TargetRoot = Join-Path $CacheDir "cargo-target/$CompilerHash/$RustTarget"
            New-Item -ItemType Directory -Force -Path $TargetRoot | Out-Null
            $TargetLock = $null
            try {
                $TargetLock = [IO.File]::Open((Join-Path $TargetRoot 'build.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
            } catch {
                throw "Windows Cargo cache is locked by another build: $TargetRoot"
            }
            $PreviousCargoTargetDir = [Environment]::GetEnvironmentVariable('CARGO_TARGET_DIR', 'Process')
            $CargoTargetDir = if ($Rebuild) { Join-Path $TargetRoot ('rebuild-' + [guid]::NewGuid().ToString('N').Substring(0, 8)) } else { Join-Path $TargetRoot 'release-build' }
            try {
                $env:CARGO_TARGET_DIR = $CargoTargetDir
                $PackageId = (cargo pkgid --locked --manifest-path $ResourceMonitorManifest).Trim()
                if (!$Rebuild -and (Test-Path -LiteralPath $CargoTargetDir)) {
                    cargo clean --locked --release --manifest-path $ResourceMonitorManifest --target $RustTarget --package $PackageId | Out-Host
                }
                cargo build --locked --release --manifest-path $ResourceMonitorManifest --target $RustTarget | Out-Host
                $BuiltBinary = Join-Path $CargoTargetDir "$RustTarget/release/t3-resource-monitor.exe"
                if (!(Test-Path -LiteralPath $BuiltBinary -PathType Leaf)) { throw "Built Windows resource monitor missing: $BuiltBinary" }
                $ExpectedDir = Join-Path $Worktree "native/resource-monitor/target/$RustTarget/release"
                New-Item -ItemType Directory -Force -Path $ExpectedDir | Out-Null
                Copy-Item -LiteralPath $BuiltBinary -Destination (Join-Path $ExpectedDir 't3-resource-monitor.exe') -Force
            } finally {
                if ($null -eq $PreviousCargoTargetDir) { [Environment]::SetEnvironmentVariable('CARGO_TARGET_DIR', [NullString]::Value, 'Process') }
                else { [Environment]::SetEnvironmentVariable('CARGO_TARGET_DIR', $PreviousCargoTargetDir, 'Process') }
                if ($Rebuild -and (Test-Path -LiteralPath $CargoTargetDir)) {
                    Remove-Item -LiteralPath $CargoTargetDir -Recurse -Force -ErrorAction SilentlyContinue
                }
                if ($TargetLock) { $TargetLock.Dispose() }
            }
        }
        $ReuseResourceMonitor = $true
    }
    $env:npm_config_store_dir = Join-Path $CacheDir 'pnpm-store'
    if ($ReuseResourceMonitor) { $env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = '1' }
    Invoke-WithT3ConnectPublicConfig -Config $PublicConfig -Action {
        Invoke-BuildStep -Label 'Windows NSIS packaging and payload validation' -Action {
            Invoke-WorktreeVp -Worktree $Worktree -Arguments @('run', 'dist:desktop:win:x64', '--skip-build', '--build-version', $Version, '--wsl-runtime', $Archive, '--output-dir', $OutputDir) 2>&1 |
                Tee-Object (Join-Path $Scratch 'windows-build.log')
            if ($LASTEXITCODE -ne 0) { throw 'Windows packaging failed' }
        }
    }
} finally {
    if ($null -eq $PreviousStoreDir) { [Environment]::SetEnvironmentVariable('npm_config_store_dir', [NullString]::Value, 'Process') }
    else { [Environment]::SetEnvironmentVariable('npm_config_store_dir', $PreviousStoreDir, 'Process') }
    if ($null -eq $PreviousReuseResourceMonitor) { [Environment]::SetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', [NullString]::Value, 'Process') }
    else { [Environment]::SetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', $PreviousReuseResourceMonitor, 'Process') }
    Pop-Location
}
if (!(Test-Path (Join-Path $OutputDir "T3-Code-$Version-x64.exe"))) { throw 'Installer missing' }
if ((git -C $Worktree rev-parse HEAD).Trim() -ne $BuildSha) { throw 'Source changed during packaging' }
Assert-Clean $Worktree
Save-BuildCheckpoint -Scratch $Scratch -Name installer -Key $BuildKey -Files @($Archive, $Installer)
Write-Host "Built $BuildSha => $OutputDir"
