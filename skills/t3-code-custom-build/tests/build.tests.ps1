param([switch]$LegacyNodeVersion)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$Root = Join-Path ([System.IO.Path]::GetTempPath()) ("t3-skill-build-test-" + [guid]::NewGuid().ToString('N'))
$Work = Join-Path $Root 'work'
$Out = Join-Path $Root 'out'
$Scratch = Join-Path $Root 'scratch'
New-Item -ItemType Directory -Path $Work, $Out, $Scratch, "$Work/apps/server/dist/client", "$Work/scripts" | Out-Null
$Mock = @{ DockerRuns = 0; DockerStarts = 0; PackagingRuns = 0; FrontendRuns = 0; FailFrontend = $false; FailPackaging = $false; FailPreflight = $false; Preflights = 0; State = 'missing'; BuildSha = ''; CacheMounts = @(); SourceMounts = @(); StorePaths = @(); PackagingStoreDirs = @(); CargoTargetDirs = @(); PackagingReuseFlags = @(); ImageId = ('sha256:' + ('a' * 64)); LinuxEnv = @() }
$PreviousAppVersion = [Environment]::GetEnvironmentVariable('APP_VERSION', 'Process')
$PreviousDesktopVersion = [Environment]::GetEnvironmentVariable('T3CODE_DESKTOP_VERSION', 'Process')
$PreviousStoreDir = [Environment]::GetEnvironmentVariable('npm_config_store_dir', 'Process')
$PreviousReuseMonitor = [Environment]::GetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', 'Process')
$PreviousCargoTargetDir = [Environment]::GetEnvironmentVariable('CARGO_TARGET_DIR', 'Process')
$ConnectConfig = [ordered]@{
    T3CODE_CLERK_PUBLISHABLE_KEY = 'pk_test_fixture'
    T3CODE_CLERK_JWT_TEMPLATE = 'fixture-template'
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID = 'fixture-oauth'
    T3CODE_RELAY_URL = 'https://relay.example.test'
}
$PreviousConnect = @{}
foreach ($Key in $ConnectConfig.Keys) { $PreviousConnect[$Key] = [Environment]::GetEnvironmentVariable($Key, 'Process') }
$Git = (Get-Command git -CommandType Application | Select-Object -First 1).Source

function git {
    # Git transport is covered by git.tests.ps1. Avoid intermittent MSYS shell
    # startup failures for local receive-pack while testing build orchestration.
    if ($args[0] -ceq 'push') {
        if ($args.Count -ne 3 -or $args[1] -cne 'origin' -or $args[2] -cne 'main') { throw 'Unexpected build push' }
        $global:LASTEXITCODE = 0
        return
    }
    & $Git @args
    $global:LASTEXITCODE = $LASTEXITCODE
}

function Assert-ConnectEnvironment {
    foreach ($Key in $ConnectConfig.Keys) {
        if ([Environment]::GetEnvironmentVariable($Key, 'Process') -cne $ConnectConfig[$Key]) { throw "Missing Connect configuration: $Key" }
    }
}

function node {
    if ($args[0] -like '*public-config.mjs') {
        if ($Mock.FailConfig) { $global:LASTEXITCODE = 1; return }
        $ConnectConfig | ConvertTo-Json -Compress; $global:LASTEXITCODE = 0; return
    }
    if ($args[0] -match '[\\/]bin[\\/]vp$') { $Forward = @($args | Select-Object -Skip 1); Invoke-TestVp @Forward; return }
    if ($args[0] -eq '--version') { 'v26.8.2' }
    elseif ($args[0] -eq '-p') { '1.0.0' }
    elseif ($args[0] -eq 'scripts/apply-web-brand-assets.ts') {
        if ($env:APP_VERSION -ne '0.1.1') { throw 'Branding saw inherited APP_VERSION' }
    } elseif ($args[0] -notin @('--input-type=module', 'scripts/update-release-package-versions.ts')) { throw 'Unexpected node command' }
    $global:LASTEXITCODE = 0
}

function docker {
    switch ($args[0]) {
        'image' { $Mock.ImageId }
        'ps' { if ($Mock.State -ne 'missing') { 'fixture-container' } }
        'inspect' {
            if ($args -contains '{{.State.Status}}') { $Mock.State }
            elseif ($args -contains '{{.Image}}') { $Mock.ImageId }
            else { ConvertTo-Json (@("BUILD_SHA=$($Mock.BuildSha)", 'BUILD_VERSION=0.1.1') + @($Mock.ConnectEnv) + @($Mock.LinuxEnv)) -Compress }
        }
        'run' {
            $Mock.ConnectEnv = @($ConnectConfig.Keys | ForEach-Object { "$_=$($ConnectConfig[$_])" })
            $Mock.LinuxEnv = @($args | Where-Object { $_ -match '^(SEA_NODE_VERSION|VITE_PLUS_VERSION|LINUX_BUILD_INPUTS|LINUX_CACHE_NAMESPACE)=' })
            if ($args -cnotcontains $Mock.ImageId) { throw 'Linux build did not use an immutable prepared image' }
            foreach ($Entry in $Mock.ConnectEnv) { if ($args -cnotcontains $Entry) { throw "Linux build missing Connect configuration: $($Entry.Split('=')[0])" } }
            if ($args -notcontains "BUILD_SHA=$($Mock.BuildSha)") { throw 'Wrong source SHA' }
            if ($args -notcontains 'SEA_NODE_VERSION=26.8.2') { throw 'SEA version not derived from source' }
            if ($args -notcontains 'VITE_PLUS_VERSION=1.0.0') { throw 'Vite+ version not derived from installation' }
            foreach ($Target in @('/input/source.tar', '/input/build.sh', '/input/client')) {
                if (!($args | Where-Object { $_ -like "*target=$Target,readonly" })) { throw "Writable input: $Target" }
            }
            $CacheMount = @($args | Where-Object { $_ -eq 'type=volume,source=t3-as-custom-linux-cache,target=/cache' })
            if ($CacheMount.Count -ne 1) { throw 'Missing reusable Linux cache volume' }
            $Mock.CacheMounts += $CacheMount[0]
            $Mock.SourceMounts += @($args | Where-Object { $_ -like 'type=volume,source=*,target=/build' })
            Set-Content (Join-Path $Out 't3-0.1.1-linux-x64.tar.gz') 'mock archive'
            $Mock.DockerRuns++
            $Mock.State = 'exited'
        }
        'start' { $Mock.DockerStarts++ }
        default { throw 'Unexpected Docker command' }
    }
    $global:LASTEXITCODE = 0
}

function rustc {
    $global:LASTEXITCODE = 0
    if ([IO.Path]::GetFullPath((Get-Location).Path) -ne [IO.Path]::GetFullPath($Work)) {
        throw "rustc ran in wrong working directory: $((Get-Location).Path)"
    }
    'rustc 1.99.1 (fixture)'
}

function cargo {
    $global:LASTEXITCODE = 0
    if ([IO.Path]::GetFullPath((Get-Location).Path) -ne [IO.Path]::GetFullPath($Work)) {
        throw "cargo ran in wrong working directory: $((Get-Location).Path)"
    }
    if ($args -notcontains '--locked') { throw 'Windows Cargo build must use --locked' }
    switch ($args[0]) {
        'pkgid' { 'path+file:///fixture/native/resource-monitor#t3-resource-monitor@0.1.0' }
        'clean' { }
        'build' {
            $Mock.CargoTargetDirs += $env:CARGO_TARGET_DIR
            $OutDir = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release'
            New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
            Set-Content (Join-Path $OutDir 't3-resource-monitor.exe') 'mock resource monitor'
        }
        default { throw "Unexpected cargo command: $($args -join ' ')" }
    }
}

function Invoke-TestVp {
    if ($args[0] -eq 'fmt') {
        $Mock.Preflights++
        $global:LASTEXITCODE = if ($Mock.FailPreflight) { 2 } else { 0 }
        return
    }
    if ($args[0] -eq 'lint') { $global:LASTEXITCODE = 0; return }
    if ($args[0] -eq 'install') {
        $StoreIndex = [array]::IndexOf($args, '--store-dir')
        if ($StoreIndex -lt 0) { throw 'Windows install has no reusable store' }
        if ($args[$StoreIndex - 1] -cne '--') {
            throw 'Package-manager options must follow the vp pass-through separator'
        }
        $Mock.StorePaths += $args[$StoreIndex + 1]
        $global:LASTEXITCODE = 0
        return
    }
    if ($args[0] -eq 'run' -and $args[1] -eq 'build:desktop') {
        Assert-ConnectEnvironment
        if ($env:APP_VERSION -ne '0.1.1') { throw 'Frontend saw inherited APP_VERSION' }
        if ($Mock.FailFrontend) { throw 'simulated frontend failure' }
        $Mock.FrontendRuns++
        New-Item -ItemType Directory -Force -Path (Join-Path $Work 'apps/desktop/dist-electron') | Out-Null
        Set-Content (Join-Path $Work 'apps/desktop/dist-electron/main.js') 'compiled desktop'
        Set-Content (Join-Path $Work 'apps/server/dist/server.js') 'compiled server'
        $global:LASTEXITCODE = 0
        return
    }
    if ($args[0] -ne 'run' -or $args[1] -ne 'dist:desktop:win:x64') { throw "Wrong packaging command: $($args | ConvertTo-Json -Compress)" }
    Assert-ConnectEnvironment
    $Mock.PackagingStoreDirs += [Environment]::GetEnvironmentVariable('npm_config_store_dir', 'Process')
    $Mock.PackagingReuseFlags += [Environment]::GetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', 'Process')
    if ($Mock.FailPackaging) { throw 'simulated packaging failure' }
    if ($args -notcontains '--skip-build' -or $args -notcontains '--wsl-runtime') { throw 'Missing WSL packaging argument' }
    $VersionIndex = [array]::IndexOf($args, '--build-version')
    if ($VersionIndex -lt 0 -or $args[$VersionIndex + 1] -ne '0.1.1') { throw 'Inherited desktop version was not overridden' }
    if ($args -notcontains (Join-Path $Out 't3-0.1.1-linux-x64.tar.gz')) { throw 'Wrong Linux archive' }
    Set-Content (Join-Path $Out 'T3-Code-0.1.1-x64.exe') 'mock installer'
    $Mock.PackagingRuns++
    $global:LASTEXITCODE = 0
}

try {
    git init --initial-branch=main $Work | Out-Null
    git -C $Work config user.name 'Skill Test'
    git -C $Work config user.email 'skill-test@example.invalid'
    git -C $Work config commit.gpgsign false
    git -C $Work config core.hooksPath (Join-Path $Root 'empty-hooks')
    Set-Content "$Work/apps/server/dist/client/index.html" '<html></html>'
    Set-Content "$Work/apps/server/vite.config.ts" @'
import rootPackageJson from "../../package.json" with { type: "json" };
const cliNodeVersion = rootPackageJson.engines.node;
const packExecutableTargets = [{ nodeVersion: cliNodeVersion }];
'@
    Set-Content "$Work/package.json" '{"engines":{"node":"26.8.2"}}'
    if ($LegacyNodeVersion) {
        Set-Content "$Work/apps/server/vite.config.ts" 'const SEA_NODE_VERSION = "26.8.2";'
    }
    New-Item -ItemType Directory -Path "$Work/node_modules/vite-plus/bin" -Force | Out-Null
    Set-Content "$Work/node_modules/vite-plus/package.json" '{"bin":{"vp":"bin/vp"}}'
    Set-Content "$Work/node_modules/vite-plus/bin/vp" 'fixture CLI'
    Set-Content "$Work/.gitignore" @('node_modules/', 'release/', 'apps/desktop/dist-electron/', 'apps/server/dist/')
    foreach ($Package in @('apps/server', 'apps/desktop', 'apps/web', 'packages/contracts')) {
        New-Item -ItemType Directory -Force -Path (Join-Path $Work $Package) | Out-Null
        Set-Content (Join-Path $Work "$Package/package.json") '{"version":"0.1.1"}'
    }
    git -C $Work add .
    git -C $Work commit -m fixture | Out-Null
    $Mock.BuildSha = (git -C $Work rev-parse HEAD).Trim()
    $MainSha = $Mock.BuildSha
    Set-Content "$Work/scripts/preflight-fixture.ts" 'export const fixture = true;'
    git -C $Work add scripts/preflight-fixture.ts
    git -C $Work commit -m customization | Out-Null
    $Mock.BuildSha = (git -C $Work rev-parse HEAD).Trim()
    git init --bare --initial-branch=main (Join-Path $Root 'origin.git') | Out-Null
    git -C $Work remote add origin (Join-Path $Root 'origin.git')
    $env:APP_VERSION = '9.9.9'
    $env:T3CODE_DESKTOP_VERSION = '9.9.9'
    $Helper = Join-Path $PSScriptRoot '../scripts/build-with-wsl.ps1'
    & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out
    & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out
    if ($Mock.DockerRuns -ne 1 -or $Mock.DockerStarts -ne 0 -or $Mock.PackagingRuns -ne 1) {
        throw 'Fresh build/resume did not execute expected stages'
    }
    Set-Content (Join-Path $Out 'T3-Code-0.1.1-x64.exe') 'tampered installer'
    & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out
    if ($Mock.DockerRuns -ne 1 -or $Mock.DockerStarts -ne 0 -or $Mock.PackagingRuns -ne 2) { throw 'Tampered installer did not rerun only packaging' }
    $ConnectConfig.T3CODE_CLERK_JWT_TEMPLATE = 'changed-template'
    $ConfigBlocked = $false
    try { & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out } catch {
        if ($_.Exception.Message -notlike 'Existing container has different T3 Connect configuration*') { throw }
        $ConfigBlocked = $true
    } finally { $ConnectConfig.T3CODE_CLERK_JWT_TEMPLATE = 'fixture-template' }
    if (!$ConfigBlocked -or $Mock.DockerStarts -or $Mock.PackagingRuns -ne 2) { throw 'Mismatched Connect container was reused' }
    $PreviousLinuxEnv = $Mock.LinuxEnv
    $Mock.LinuxEnv = @($Mock.LinuxEnv | Where-Object { $_ -notlike 'LINUX_BUILD_INPUTS=*' })
    $ToolingBlocked = $false
    try { & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out } catch {
        if ($_.Exception.Message -notlike 'Existing container has different Linux helper/tooling inputs; see references/caching.md*') { throw }
        $ToolingBlocked = $true
    } finally { $Mock.LinuxEnv = $PreviousLinuxEnv }
    if (!$ToolingBlocked -or $Mock.DockerStarts -or $Mock.PackagingRuns -ne 2) { throw 'Legacy container resumed without tooling checks or recovery guidance' }
    $Mock.State = 'running'
    $Blocked = $false
    try {
        & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_15_39 -Version 0.1.1 -OutputDir $Out
    } catch {
        if ($_.Exception.Message -notlike 'Build container is running*') { throw }
        $Blocked = $true
    }
    if (!$Blocked -or $Mock.PackagingRuns -ne 2) { throw 'Active-build guard failed' }

    $Mock.State = 'exited'
    $Run = Join-Path $Scratch 'run.json'
    @{
        Merged = $true; Built = $false; Work = $Work; BuildBranch = 'main'; Scratch = $Scratch
        Version = '0.1.1'; Stamp = '202610171539'; RunId = '2026_10_17_15_39'; Out = $Out; BuildSha = ''
        MainSha = $MainSha
    } | ConvertTo-Json | Set-Content $Run
    $Workflow = Join-Path $PSScriptRoot '../scripts/workflow.ps1'
    $RunBeforeGuard = Get-Content $Run -Raw
    $UnsafeRun = $RunBeforeGuard | ConvertFrom-Json -AsHashtable
    $UnsafeRun.Work = Join-Path $Work '.git/as-custom/build'
    $UnsafeRun | ConvertTo-Json | Set-Content $Run
    $LocationBlocked = $false
    try { & $Workflow -Stage Build -Run $Run } catch {
        if ($_.Exception.Message -notlike 'Build worktrees must be outside .git*') { throw }
        $LocationBlocked = $true
    } finally { Set-Content $Run $RunBeforeGuard }
    if (!$LocationBlocked -or $Mock.StorePaths.Count -or $Mock.FrontendRuns) { throw 'Unsafe worktree reached dependency installation or compilation' }
    $Mock.FailConfig = $true
    $ConfigBlocked = $false
    try { & $Workflow -Stage Build -Run $Run } catch {
        if ($_.Exception.Message -notlike 'Could not resolve public T3 Connect configuration*') { throw }
        $ConfigBlocked = $true
    } finally { $Mock.FailConfig = $false }
    if (!$ConfigBlocked -or $Mock.StorePaths.Count -or $Mock.FrontendRuns) { throw 'Missing Connect config reached dependency installation or compilation' }
    & $Workflow -Stage Build -Run $Run
    if ($Mock.FrontendRuns -ne 1 -or $Mock.PackagingRuns -ne 3) { throw 'Build stage did not complete' }
    if ($env:APP_VERSION -ne '9.9.9' -or $env:T3CODE_DESKTOP_VERSION -ne '9.9.9') { throw 'Build changed caller environment' }
    $Completed = Get-Content $Run -Raw | ConvertFrom-Json
    if ($Mock.Preflights -ne 1 -or $Completed.PreflightSha -ne $Mock.BuildSha) { throw 'Build did not validate its pinned source' }
    & $Workflow -Stage Build -Run $Run
    if ($Mock.Preflights -ne 1 -or $Mock.FrontendRuns -ne 1 -or $Mock.PackagingRuns -ne 3) { throw 'Successful retry repeated verified stages' }
    $Mock.FailPreflight = $true
    $Failed = $false
    try { & $Workflow -Stage Build -Run $Run -Rebuild } catch {
        if ($_.Exception.Message -notlike 'Preflight formatting failed*') { throw }
        $Failed = $true
    }
    $Blocked = Get-Content $Run -Raw | ConvertFrom-Json
    if (!$Failed -or $Mock.FrontendRuns -ne 1 -or $Mock.PackagingRuns -ne 3 -or $Blocked.Built -or $Blocked.PreflightSha) {
        throw 'Failed preflight reached compilation/packaging or kept stale verification'
    }
    $Mock.FailPreflight = $false
    $Mock.FailFrontend = $true
    $Failed = $false
    try { & $Workflow -Stage Build -Run $Run -Rebuild } catch {
        if ($_.Exception.Message -ne 'simulated frontend failure') { throw }
        $Failed = $true
    }
    if (!$Failed -or $env:APP_VERSION -ne '9.9.9' -or (Get-Content $Run -Raw | ConvertFrom-Json).Built) {
        throw 'Failed build did not restore environment or clear completion state'
    }
    $Mock.State = 'missing'
    & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_16_00 -Version 0.1.1 -OutputDir $Out
    if (@($Mock.CacheMounts | Sort-Object -Unique).Count -ne 1 -or @($Mock.SourceMounts | Sort-Object -Unique).Count -ne 2) {
        throw 'Different runs must share caches but not source workspaces'
    }
    $ExpectedStore = [IO.Path]::GetFullPath((Join-Path $Work 'release/as-custom/cache/pnpm-store'))
    if ($Mock.StorePaths.Count -ne 3 -or @($Mock.StorePaths | Where-Object { [IO.Path]::GetFullPath($_) -ne $ExpectedStore }).Count) {
        throw 'Windows store was not reused outside the run scratch directory'
    }
    # Packaging failures must preserve the independent compilation checkpoint.
    $Mock.FailFrontend = $false
    $Mock.State = 'missing'
    $Mock.FailPackaging = $true
    $Failed = $false
    try { & $Workflow -Stage Build -Run $Run } catch {
        if ($_.Exception.Message -ne 'simulated packaging failure') { throw }
        $Failed = $true
    }
    if (!$Failed) { throw 'Packaging failure fixture did not fail' }
    $Compiled = $Mock.FrontendRuns
    $Mock.FailPackaging = $false
    & $Workflow -Stage Build -Run $Run
    if ($Mock.FrontendRuns -ne $Compiled) { throw 'Packaging retry repeated successful Windows compilation' }
    $Installs = $Mock.StorePaths.Count
    & $Workflow -Stage Build -Run $Run
    if ($Mock.StorePaths.Count -ne $Installs) { throw 'Verified final-artifact retry installed dependencies' }
    Set-Content (Join-Path $Out 'T3-Code-0.1.1-x64.exe') 'tampered installer again'
    Set-Content (Join-Path $Work 'apps/desktop/dist-electron/main.js') 'tampered compilation'
    & $Workflow -Stage Build -Run $Run
    if ($Mock.FrontendRuns -ne $Compiled + 1) { throw 'Tampered compilation checkpoint was reused' }
    foreach ($Key in $ConnectConfig.Keys) {
        if ([Environment]::GetEnvironmentVariable($Key, 'Process') -cne $PreviousConnect[$Key]) { throw "Build leaked Connect configuration: $Key" }
    }
    if (@($Mock.PackagingStoreDirs | Where-Object { [IO.Path]::GetFullPath($_) -ne $ExpectedStore }).Count) {
        throw 'Windows packaging did not receive the shared pnpm store via npm_config_store_dir'
    }
    if ([Environment]::GetEnvironmentVariable('npm_config_store_dir', 'Process') -cne $PreviousStoreDir) {
        throw 'Build leaked npm_config_store_dir'
    }
    if ($IsWindows) {
        New-Item -ItemType Directory -Force -Path "$Work/native/resource-monitor" | Out-Null
        Set-Content "$Work/native/resource-monitor/Cargo.toml" '[package]'
        Set-Content "$Work/scripts/build-desktop-artifact.ts" 'const x = "T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR";'
        Add-Content "$Work/.gitignore" "`nnative/**/target/"
        git -C $Work add .
        git -C $Work commit -m 'add resource monitor fixture' | Out-Null
        $Mock.BuildSha = (git -C $Work rev-parse HEAD).Trim()
        $Mock.State = 'missing'
        $Mock.CargoTargetDirs = @()
        $Mock.PackagingReuseFlags = @()
        & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_17_00 -Version 0.1.1 -OutputDir $Out
        if ($Mock.CargoTargetDirs.Count -ne 1 -or !$Mock.CargoTargetDirs[0].StartsWith([IO.Path]::GetFullPath((Join-Path $Work 'release/as-custom/cache/cargo-target')))) {
            throw 'Windows resource monitor did not use the shared Cargo target cache'
        }
        if ($Mock.PackagingReuseFlags[-1] -cne '1') { throw 'Windows packaging did not receive T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=1' }
        & $Helper -Worktree $Work -Scratch $Scratch -RunId 2026_10_17_17_00 -Version 0.1.1 -OutputDir $Out -Rebuild
        if ($Mock.CargoTargetDirs.Count -ne 2 -or $Mock.CargoTargetDirs[1] -ceq $Mock.CargoTargetDirs[0] -or (Test-Path -LiteralPath $Mock.CargoTargetDirs[1])) {
            throw 'Windows resource monitor -Rebuild did not use and clean an isolated target directory'
        }
        if ([Environment]::GetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', 'Process') -cne $PreviousReuseMonitor -or
            [Environment]::GetEnvironmentVariable('CARGO_TARGET_DIR', 'Process') -cne $PreviousCargoTargetDir) {
            throw 'Build leaked Windows Cargo cache environment variables'
        }
    }
    Write-Host 'PASS: Connect config in Windows/WSL; config guard before installation; mismatched-container rejection; environment restoration; isolated sources; reusable caches; Windows Cargo cache; build/resume guards'
} finally {
    [Environment]::SetEnvironmentVariable('APP_VERSION', $PreviousAppVersion, 'Process')
    [Environment]::SetEnvironmentVariable('T3CODE_DESKTOP_VERSION', $PreviousDesktopVersion, 'Process')
    [Environment]::SetEnvironmentVariable('npm_config_store_dir', $PreviousStoreDir, 'Process')
    [Environment]::SetEnvironmentVariable('T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR', $PreviousReuseMonitor, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_TARGET_DIR', $PreviousCargoTargetDir, 'Process')
    foreach ($Key in $PreviousConnect.Keys) {
        if ($null -eq $PreviousConnect[$Key]) { Remove-Item -LiteralPath "Env:$Key" -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($Key, $PreviousConnect[$Key], 'Process') }
    }
    Remove-Item -LiteralPath $Root -Recurse -Force
}
