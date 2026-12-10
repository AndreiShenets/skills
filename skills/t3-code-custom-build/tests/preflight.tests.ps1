$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$Root = Join-Path ([IO.Path]::GetTempPath()) ("t3-skill-preflight-test-" + [guid]::NewGuid().ToString('N'))
$Work = Join-Path $Root 'work'
$Log = Join-Path $Root 'preflight.log'
$Mock = @{ Calls = @(); FailOn = ''; ThrowOn = ''; ExitCode = 0 }
$PreflightEnvironment = @('ELECTRON_RUN_AS_NODE', 'GH_TOKEN', 'GITHUB_TOKEN')
$PreviousEnvironment = @{}
foreach ($Name in $PreflightEnvironment) {
    $PreviousEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
}

function Assert-CallerState {
    param([string]$Location, [switch]$Unset, [switch]$Empty)
    if ((Get-Location).Path -ne $Location) { throw 'Caller location was not restored' }
    foreach ($Name in $PreflightEnvironment) {
        $Expected = if ($Unset) { $null } elseif ($Empty) { '' } else { "fixture-$Name" }
        if ([Environment]::GetEnvironmentVariable($Name, 'Process') -cne $Expected) {
            throw "Caller environment was not restored: $Name"
        }
    }
}

function Assert-TestWorkers {
    param([string[]]$Arguments)
    $Index = [array]::IndexOf($Arguments, '--maxWorkers')
    if ($IsWindows) {
        if ($Index -ne 2 -or $Arguments[$Index + 1] -cne '2') { throw 'Windows tests need two workers in every batch' }
    } elseif ($Index -ne -1) { throw 'Non-Windows test concurrency changed' }
    if ($Arguments -contains '--retry') { throw 'Focused checks must not retry failures' }
}

function node {
    if ($args[0] -notmatch '[\\/]bin[\\/]vp$') { throw 'Preflight did not invoke the worktree-local Node CLI' }
    $Arguments = @($args | Select-Object -Skip 1)
    foreach ($Name in $PreflightEnvironment) {
        if ($null -ne [Environment]::GetEnvironmentVariable($Name, 'Process')) { throw "Caller environment leaked into preflight: $Name" }
    }
    $Mock.Calls += ,$Arguments
    $Kind = if ($Arguments[-1] -eq 'ensure:electron') { 'electron' }
        elseif ($Arguments[0] -eq 'run' -or $Arguments[0] -eq 'exec') { 'typecheck' }
        else { $Arguments[0] }
    if ($Kind -eq $Mock.ThrowOn) { throw 'simulated invocation exception' }
    $global:LASTEXITCODE = if ($Kind -eq $Mock.FailOn) { $Mock.ExitCode } else { 0 }
    if ($LASTEXITCODE) { Write-Output 'simulated check failure' }
}

try {
    New-Item -ItemType Directory -Path "$Work/apps/web/src", "$Work/apps/desktop", "$Work/apps/untouched", "$Work/apps/deleted/src", "$Work/apps/mobile/src", "$Work/apps/mobile-nitro/src", "$Work/scripts" -Force | Out-Null
    New-Item -ItemType Directory -Path "$Work/node_modules/vite-plus/bin" -Force | Out-Null
    Set-Content "$Work/node_modules/vite-plus/package.json" '{"bin":{"vp":"bin/vp"}}'
    Set-Content "$Work/node_modules/vite-plus/bin/vp" 'fixture CLI'
    Set-Content "$Work/.gitignore" 'node_modules/'
    git init --initial-branch=main $Work | Out-Null
    git -C $Work config user.name 'Skill Test'
    git -C $Work config user.email 'skill-test@example.invalid'
    git -C $Work config commit.gpgsign false
    git -C $Work config core.hooksPath (Join-Path $Root 'empty-hooks')
    Set-Content "$Work/apps/web/package.json" '{"name":"web"}'
    Set-Content "$Work/apps/web/vite.config.ts" 'export default { run: { tasks: { typecheck: { command: "tsc-rs --noEmit" } } } };'
    Set-Content "$Work/apps/desktop/package.json" '{"name":"desktop","scripts":{"ensure:electron":"node scripts/ensure-electron-runtime.mjs"}}'
    Set-Content "$Work/apps/untouched/package.json" '{"name":"untouched","scripts":{"typecheck":"tsc-rs --noEmit"}}'
    Set-Content "$Work/apps/deleted/package.json" '{"name":"deleted","scripts":{"typecheck":"tsc-rs --noEmit"}}'
    Set-Content "$Work/apps/mobile/package.json" '{"name":"mobile","scripts":{"typecheck":"tsc-rs --noEmit"}}'
    Set-Content "$Work/apps/mobile-nitro/package.json" '{"name":"mobile-nitro","scripts":{"typecheck":"tsc-rs --noEmit"}}'
    Set-Content "$Work/apps/deleted/src/removed.ts" 'deleted source'
    Set-Content "$Work/apps/web/src/deleted.test.ts" 'old test'
    Set-Content "$Work/apps/web/src/existing.test.ts" 'existing test'
    Set-Content "$Work/apps/web/src/unchanged.test.ts" 'unrelated test'
    Set-Content "$Work/apps/web/src/existing.browser.test.tsx" 'unchanged browser sibling'
    Set-Content "$Work/apps/web/src/existing.live.spec.ts" 'unchanged live sibling'
    Set-Content "$Work/apps/web/src/unchanged.browser.test.tsx" 'unrelated browser test'
    Set-Content "$Work/scripts/tsconfig.json" '{}'
    Set-Content "$Work/scripts/package.json" '{"name":"scripts","scripts":{"typecheck":"tsc --noEmit"}}'
    git -C $Work add .
    git -C $Work commit -m baseline | Out-Null
    $Base = (git -C $Work rev-parse HEAD).Trim()
    Set-Content "$Work/apps/web/src/new file.ts" 'source'
    Set-Content "$Work/apps/web/src/new file.test.ts" 'test'
    Set-Content "$Work/apps/web/src/existing.ts" 'source with existing sibling test'
    Set-Content "$Work/apps/web/src/authorized.browser.test.tsx" 'browser test'
    Set-Content "$Work/apps/web/src/provider.live.test.ts" 'live test'
    Set-Content "$Work/apps/mobile/src/screen.ts" 'mobile source'
    Set-Content "$Work/apps/mobile/src/screen.test.ts" 'mobile test'
    Set-Content "$Work/apps/mobile-nitro/src/app.ts" 'mobile nitro source'
    Set-Content "$Work/scripts/build.ts" 'script'
    Remove-Item -LiteralPath "$Work/apps/web/src/deleted.test.ts"
    Remove-Item -LiteralPath "$Work/apps/deleted/src/removed.ts"
    git -C $Work add .
    git -C $Work commit -m customization | Out-Null
    . (Join-Path $PSScriptRoot '../scripts/preflight.ps1')
    foreach ($Name in $PreflightEnvironment) { [Environment]::SetEnvironmentVariable($Name, "fixture-$Name", 'Process') }
    $Location = (Get-Location).Path
    Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $Base -LogPath $Log
    Assert-CallerState -Location $Location
    if ($Mock.Calls.Count -ne 5) { throw "Expected formatting, lint, batched package/scripts typecheck, Electron initialization, and focused tests; got $($Mock.Calls.Count)" }
    if ($Mock.Calls[0][0] -ne 'fmt' -or $Mock.Calls[1][0] -ne 'lint' -or $Mock.Calls[-1][0] -ne 'test') { throw 'Wrong validation order' }
    if (($Mock.Calls[-2] -join ' ') -cne 'run --filter ./apps/desktop ensure:electron') { throw 'Initialize the checkout Electron runtime before focused tests' }
    if ((Get-Content $Log -Raw) -notmatch 'PASS: Preflight Electron runtime') { throw 'Missing Electron initialization report' }
    $Typecheck = @($Mock.Calls | Where-Object { $_[0] -eq 'run' -and $_[-1] -eq 'typecheck' })
    if ($Typecheck.Count -ne 1 -or ($Typecheck[0] -join ' ') -cne 'run --concurrency-limit 4 --filter ./apps/deleted --filter ./apps/web --filter ./scripts typecheck') {
        throw "Typechecks must batch affected Windows packages/scripts concurrently and skip mobile/unrelated packages; got: $($Typecheck[0] -join ' ')"
    }
    if (@($Mock.Calls | Where-Object { $_ -contains 'tsc-rs' }).Count) {
        throw 'Scripts must use their package typecheck, not a hard-coded compiler executable'
    }
    $Test = $Mock.Calls[-1]
    Assert-TestWorkers -Arguments $Test
    if ($Test -notcontains 'apps/web/src/new file.test.ts' -or $Test -notcontains 'apps/web/src/existing.test.ts') { throw 'Missing changed/sibling test' }
    if (@($Test | Where-Object { $_ -match 'browser|live|deleted|unchanged|mobile' }).Count) { throw 'Unsafe, mobile, or unrelated test selected' }
    if ((Get-Content $Log -Raw) -notmatch 'Manual verification not run.*authorized.browser.test.tsx') { throw 'Missing manual-test report' }
    foreach ($Sibling in @('existing.browser.test.tsx', 'existing.live.spec.ts')) {
        if ((Get-Content $Log -Raw) -notmatch "Manual verification not run.*$([regex]::Escape($Sibling))") {
            throw "Missing unchanged browser/live sibling report: $Sibling"
        }
    }
    if ((Get-Content $Log -Raw) -match 'Manual verification not run.*unchanged.browser.test.tsx') { throw 'Unrelated browser test was reported' }
    if ((Get-Content $Log -Raw) -notmatch 'PASS: Preflight focused tests') { throw 'Missing successful-check report' }

    $Attempt = 0
    foreach ($Kind in @('fmt', 'lint', 'typecheck', 'electron', 'test')) {
        $PreviousLog = Get-Content $Log -Raw
        $Attempt++
        $Mock.Calls = @()
        $Mock.FailOn = $Kind
        $Mock.ExitCode = 2
        $Failed = $false
        try { Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $Base -LogPath $Log } catch {
            if ($_.Exception.Message -notlike '*failed (exit 2)*') { throw }
            $Failed = $true
        }
        if (!$Failed) { throw 'Failure did not stop checks' }
        Assert-CallerState -Location $Location
        if ((Get-Content $Log -Raw) -notmatch 'FAIL: .*exit 2') { throw 'Missing failed-check report' }
        $ArchivedLog = Join-Path $Root ('preflight.attempt-{0:D4}.log' -f $Attempt)
        if (!(Test-Path $ArchivedLog) -or (Get-Content $ArchivedLog -Raw) -cne $PreviousLog) { throw 'Retry overwrote the previous attempt log' }
        if ($Kind -ne 'test' -and @($Mock.Calls | Where-Object { $_[0] -eq 'test' }).Count) { throw 'Checks continued after failure' }
        if ($Kind -eq 'test' -and @($Mock.Calls | Where-Object { $_[0] -eq 'test' }).Count -ne 1) { throw 'Failed focused tests were retried' }
    }
    $Mock.Calls = @()
    $Mock.FailOn = ''
    $FailedLog = Get-Content $Log -Raw
    Invoke-CustomBuildPreflight -Worktree $Work -BaseRef HEAD -LogPath $Log
    if ($Mock.Calls.Count) { throw 'Empty scopes must not run repository-wide checks' }
    if ((Get-Content (Join-Path $Root 'preflight.attempt-0006.log') -Raw) -cne $FailedLog) { throw 'Successful retry lost the failed test log' }
    if ((Get-Content (Join-Path $Root 'preflight.attempt-0001.log') -Raw) -notmatch 'PASS: Preflight focused tests') { throw 'Later retries changed an earlier archive' }

    $SplitArguments = ${function:Split-BuildFileArguments}
    function Split-BuildFileArguments {
        param([string[]]$Prefix, [string[]]$Files)
        & $SplitArguments -Prefix $Prefix -Files $Files -MaxCharacters 70
    }
    $Mock.Calls = @()
    Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $Base -LogPath (Join-Path $Root 'batched.log')
    $TestBatches = @($Mock.Calls | Where-Object { $_[0] -eq 'test' })
    foreach ($Batch in $TestBatches) { Assert-TestWorkers -Arguments $Batch }
    $Initializations = @($Mock.Calls | Where-Object { $_[-1] -eq 'ensure:electron' })
    if ($TestBatches.Count -lt 2 -or $Initializations.Count -ne 1) { throw 'Initialize Electron once, not once per focused-test batch' }
    $FirstTest = @($Mock.Calls | ForEach-Object { $_[0] }).IndexOf('test')
    if ($Mock.Calls[$FirstTest - 1][-1] -ne 'ensure:electron') { throw 'Batched tests started before Electron initialization' }
    Set-Item Function:Split-BuildFileArguments $SplitArguments

    $Mock.Calls = @()
    $Mock.ThrowOn = 'test'
    $Threw = $false
    try { Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $Base -LogPath (Join-Path $Root 'throwing.log') } catch {
        if ($_.Exception.Message -notlike '*simulated invocation exception*') { throw }
        $Threw = $true
    }
    if (!$Threw) { throw 'Invocation exception was swallowed' }
    Assert-CallerState -Location $Location
    $Mock.ThrowOn = ''

    foreach ($Name in $PreflightEnvironment) { [Environment]::SetEnvironmentVariable($Name, '', 'Process') }
    $Mock.ThrowOn = 'fmt'
    $Threw = $false
    try { Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $Base -LogPath (Join-Path $Root 'empty-environment.log') } catch {
        if ($_.Exception.Message -notlike '*simulated invocation exception*') { throw }
        $Threw = $true
    }
    if (!$Threw) { throw 'Empty-environment invocation exception was swallowed' }
    Assert-CallerState -Location $Location -Empty
    $Mock.ThrowOn = ''

    $NoTestBase = (git -C $Work rev-parse HEAD).Trim()
    Set-Content "$Work/README.md" 'Documentation-only customization'
    git -C $Work add README.md
    git -C $Work commit -m documentation | Out-Null
    $Mock.Calls = @()
    foreach ($Name in $PreflightEnvironment) { [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'Process') }
    Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $NoTestBase -LogPath (Join-Path $Root 'no-tests.log')
    if ($Mock.Calls.Count -ne 1 -or $Mock.Calls[0][0] -ne 'fmt') { throw 'Scopes without tests must not initialize Electron' }
    Assert-CallerState -Location $Location -Unset
    $Mock.FailOn = 'fmt'
    $Failed = $false
    try { Invoke-CustomBuildPreflight -Worktree $Work -BaseRef $NoTestBase -LogPath (Join-Path $Root 'unset-failure.log') } catch {
        if ($_.Exception.Message -notlike '*failed (exit 2)*') { throw }
        $Failed = $true
    }
    if (!$Failed) { throw 'Unset-environment failure did not stop checks' }
    Assert-CallerState -Location $Location -Unset
    Write-Host 'PASS: package typechecks; isolated/restored credentials and harness flags; bounded Windows test batches; single Electron initialization; failure/exception guards; archived logs'
} finally {
    foreach ($Name in $PreflightEnvironment) {
        if ($null -eq $PreviousEnvironment[$Name]) {
            [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'Process')
        } else {
            [Environment]::SetEnvironmentVariable($Name, $PreviousEnvironment[$Name], 'Process')
        }
    }
    Remove-Item -LiteralPath $Root -Recurse -Force
}
