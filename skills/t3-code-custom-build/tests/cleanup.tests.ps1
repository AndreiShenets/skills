$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot '../scripts/cleanup.ps1')
$Name = 't3-as-custom-2026-10-20-07-58'
$Mock = @{ Container = $true; Volume = $true; Status = 'exited'; Sha = 'source'; Mount = $Name; Removes = @(); FailVolume = $true }
$State = @{ ReleaseUrl = 'https://example.invalid/release'; RunId = '2026_10_20_07_58'; BuildSha = 'source'; Version = '0.1.1'; CleanupPending = $true }
function docker {
    $global:LASTEXITCODE = 0
    switch ($args[0]) {
        ps { if ($Mock.Container) { $Name } }
        inspect { @{ Name = "/$Name"; State = @{ Status = $Mock.Status }; Config = @{ Env = @("BUILD_SHA=$($Mock.Sha)", 'BUILD_VERSION=0.1.1') }; Mounts = @(@{ Destination = '/build'; Type = 'volume'; Name = $Mock.Mount }) } | ConvertTo-Json -Depth 5 }
        rm {
            if ($args.Count -ne 2 -or $args[1] -cne $Name -or !$State.CleanupVolumeVerified) { throw 'Unsafe container deletion' }
            $Mock.Removes += 'container'; $Mock.Container = $false
        }
        volume {
            if ($args[1] -eq 'ls') { if ($Mock.Volume) { $Name; 't3-as-custom-linux-cache' }; return }
            if ($args[1] -ne 'rm' -or $args.Count -ne 3 -or $args[2] -cne $Name) { throw 'Unsafe volume deletion' }
            if ($Mock.FailVolume) { throw 'simulated volume removal failure' }
            $Mock.Removes += 'volume'; $Mock.Volume = $false
        }
        default { throw 'Unexpected Docker call' }
    }
}
foreach ($Case in @('running', 'source-mismatch', 'mount-mismatch', 'unpublished')) {
    $Mock.Status = if ($Case -eq 'running') { 'running' } else { 'exited' }
    $Mock.Sha = if ($Case -eq 'source-mismatch') { 'other' } else { 'source' }
    $Mock.Mount = if ($Case -eq 'mount-mismatch') { 't3-as-custom-linux-cache' } else { $Name }
    $State.ReleaseUrl = if ($Case -eq 'unpublished') { '' } else { 'https://example.invalid/release' }
    $Failed = $false
    try { Remove-PublishedBuildResources -State $State -SaveState {} } catch { $Failed = $true }
    if (!$Failed -or $Mock.Removes.Count) { throw "Unsafe cleanup was not blocked: $Case" }
}
$State.ReleaseUrl = 'https://example.invalid/release'; $Mock.Status = 'exited'; $Mock.Sha = 'source'; $Mock.Mount = $Name
try { Remove-PublishedBuildResources -State $State -SaveState {} } catch {
    if ($_.Exception.Message -ne 'simulated volume removal failure') { throw }
}
if ($Mock.Container -or !$Mock.Volume -or !$State.CleanupPending -or $State.CleanupVolumeVerified -cne $Name) { throw 'Interrupted cleanup lost its recovery record' }
$Mock.FailVolume = $false
Remove-PublishedBuildResources -State $State -SaveState {}
Remove-PublishedBuildResources -State $State -SaveState {}
if ($Mock.Volume -or $State.CleanupPending -or ($Mock.Removes -join ',') -ne 'container,volume') { throw 'Cleanup retry was not idempotent' }
$Mock.Volume = $true; $State.CleanupVolumeVerified = ''
$Failed = $false
try { Remove-PublishedBuildResources -State $State -SaveState {} } catch { $Failed = $true }
if (!$Failed) { throw 'Unverified orphan volume was removed' }

# Exercise real Git worktree, artifact, scratch, and shared-cache protection.
$Mock.Container = $false; $Mock.Volume = $false; $Mock.Removes = @()
$Root = Join-Path ([IO.Path]::GetTempPath()) ("t3-skill-cleanup-test-" + [guid]::NewGuid().ToString('N'))
$Repo = Join-Path $Root 'repo'
$Data = Join-Path $Repo 'release/as-custom'
$Cache = Join-Path $Data 'cache'
$RunName = '2026_10_20_07_58-fixture1'
$Work = Join-Path $Data $RunName
$Out = Join-Path $Data '2026_10_20_07_58'
$Scratch = Join-Path $Data "runs/$RunName"
$LingeringMerge = Join-Path $Scratch 'merge-leftover'
try {
    git init --initial-branch=main $Repo | Out-Null
    git -C $Repo config user.name 'Skill Test'
    git -C $Repo config user.email 'skill-test@example.invalid'
    git -C $Repo config commit.gpgsign false
    git -C $Repo config core.hooksPath (Join-Path $Root 'empty-hooks')
    Set-Content (Join-Path $Repo '.gitignore') 'release/'
    Set-Content (Join-Path $Repo 'base.txt') 'base'
    git -C $Repo add .
    git -C $Repo commit -m fixture | Out-Null
    $Sha = (git -C $Repo rev-parse HEAD).Trim()
    New-Item -ItemType Directory -Force -Path $Cache, $Out, $Scratch | Out-Null
    Set-Content (Join-Path $Cache 'sentinel') 'keep-cache'
    Set-Content (Join-Path $Out 'AS-Code-0.1.1-202610200758-x64.exe') 'artifact'
    Set-Content (Join-Path $Scratch 'preflight.log') 'log'
    Set-Content (Join-Path $Scratch 'run.json') '{}'
    Set-Content (Join-Path $Scratch 'run.json.lock') ''
    git -C $Repo worktree add -b custom_builds/2026_10_20_07_58 $Work $Sha | Out-Null
    git -C $Repo worktree add -b customizations/leftover $LingeringMerge $Sha | Out-Null
    $TrackedSubdir = Join-Path $Repo 'apps'
    New-Item -ItemType Directory -Force -Path $TrackedSubdir | Out-Null

    $LocalState = @{
        ReleaseUrl = 'https://example.invalid/release'; RunId = '2026_10_20_07_58'
        BuildSha = $Sha; Version = '0.1.1'; BuildBranch = 'custom_builds/2026_10_20_07_58'
        Repo = $Repo; Work = $Work; Out = $Out; Scratch = $Scratch; Cache = $Cache; CleanupPending = $true
    }

    # Unrecorded linked worktree under scratch must stop cleanup.
    $UnrecordedBlocked = $false
    try { Remove-PublishedBuildResources -State $LocalState -SaveState {} } catch {
        if ($_.Exception.Message -notlike 'Refusing cleanup of unrecorded worktree under scratch*') { throw }
        $UnrecordedBlocked = $true
    }
    if (!$UnrecordedBlocked -or !(Test-Path -LiteralPath $LingeringMerge)) { throw 'Unrecorded worktree under scratch was not protected' }

    # Register the scratch worktree as owned by this run.
    Set-Content (Join-Path $Scratch 'scratch-worktrees.txt') $LingeringMerge

    # Dirty build worktree must stop cleanup.
    Set-Content (Join-Path $Work 'dirty.txt') 'uncommitted'
    $DirtyBlocked = $false
    try { Remove-PublishedBuildResources -State $LocalState -SaveState {} } catch {
        if ($_.Exception.Message -notlike 'Refusing cleanup of dirty build worktree*') { throw }
        $DirtyBlocked = $true
    }
    Remove-Item -LiteralPath (Join-Path $Work 'dirty.txt')
    if (!$DirtyBlocked -or !(Test-Path -LiteralPath $Work) -or !(Test-Path -LiteralPath $Out)) { throw 'Dirty build worktree was not protected' }

    # Path overlapping shared cache, main checkout, checkout subdirectories, or outside data root must be refused.
    foreach ($UnsafeCase in @(
        @{ Out = $Cache; Pattern = '*overlapping shared cache*' },
        @{ Out = $Data; Pattern = '*overlapping shared cache*' },
        @{ Out = (Join-Path $Repo '.git'); Pattern = '*outside custom-build data root*' },
        @{ Out = $TrackedSubdir; Pattern = '*outside custom-build data root*' },
        @{ Out = (Join-Path $Data 'wrong_name'); Pattern = '*unexpected directory name*' },
        @{ Scratch = (Join-Path $Data 'runs'); Pattern = '*shared runs root*' },
        @{ Work = $Repo; Pattern = '*overlapping main checkout*' }
    )) {
        if ($UnsafeCase.Out -and !(Test-Path -LiteralPath $UnsafeCase.Out)) { New-Item -ItemType Directory -Force -Path $UnsafeCase.Out | Out-Null }
        $BadState = $LocalState.Clone()
        foreach ($Key in $UnsafeCase.Keys) { if ($Key -ne 'Pattern') { $BadState[$Key] = $UnsafeCase[$Key] } }
        $UnsafeBlocked = $false
        try { Remove-PublishedBuildResources -State $BadState -SaveState {} } catch {
            if ($_.Exception.Message -notlike $UnsafeCase.Pattern) { throw }
            $UnsafeBlocked = $true
        }
        if (!$UnsafeBlocked) { throw "Unsafe path cleanup was not blocked: $($UnsafeCase.Pattern)" }
    }
    Remove-Item -LiteralPath (Join-Path $Data 'wrong_name') -Recurse -Force -ErrorAction SilentlyContinue

    # Verified clean run removes build worktree, lingering scratch worktree, artifacts, and scratch contents; keeps cache and main checkout.
    Remove-PublishedBuildResources -State $LocalState -SaveState {}
    if ($LocalState.CleanupPending) { throw 'CleanupPending was not cleared' }
    if ((Test-Path -LiteralPath $Work) -or (Test-Path -LiteralPath $LingeringMerge) -or (Test-Path -LiteralPath $Out)) {
        throw 'Published worktrees or artifacts were not removed'
    }
    if ((Test-Path -LiteralPath (Join-Path $Scratch 'preflight.log')) -or !(Test-Path -LiteralPath (Join-Path $Scratch 'run.json'))) {
        throw 'Scratch contents were not cleaned safely while lock is active'
    }
    Remove-PublishedScratchDirectory -Scratch $Scratch -Cache $Cache -MainCheckout $Repo
    if ((Test-Path -LiteralPath $Scratch) -or (Test-Path -LiteralPath (Join-Path $Data 'runs'))) {
        throw 'Published scratch directory or empty runs parent was not removed'
    }
    if ((Get-Content (Join-Path $Cache 'sentinel') -Raw).Trim() -cne 'keep-cache') { throw 'Shared cache was modified or removed' }
    if ((@(git -C $Repo worktree list --porcelain | Where-Object { $_ -like 'worktree *' })).Count -ne 1) {
        throw 'Linked worktrees remained registered after cleanup'
    }
    # Idempotent retry after everything is already removed.
    Remove-PublishedBuildResources -State $LocalState -SaveState {}
    Write-Host 'PASS: verified stopped-run cleanup; worktree/artifact/scratch removal; shared cache and main checkout protection; failure retention; interrupted cleanup recovery; absent resources; orphan refusal'
} finally {
    Remove-Item -LiteralPath $Root -Recurse -Force -ErrorAction SilentlyContinue
}
