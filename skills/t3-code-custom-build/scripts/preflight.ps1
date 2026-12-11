$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'progress.ps1')
. (Join-Path $PSScriptRoot 'tooling.ps1')

function Invoke-CustomBuildPreflight {
    param(
        [Parameter(Mandatory)][string]$Worktree,
        [Parameter(Mandatory)][string]$BaseRef,
        [Parameter(Mandatory)][string]$LogPath
    )
    git -C $Worktree merge-base --is-ancestor $BaseRef HEAD
    $ChangedPaths = @(git -C $Worktree -c core.quotepath=false diff --no-renames --name-only --diff-filter=ACMDT $BaseRef HEAD | Sort-Object -Unique)
    $Files = @($ChangedPaths | Where-Object { Test-Path -LiteralPath (Join-Path $Worktree $_) -PathType Leaf })
    $CodeFiles = @($Files | Where-Object { $_ -match '\.[cm]?[jt]sx?$' })
    $FormatFiles = @($Files | Where-Object { $_ -match '\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|css|html)$' })
    # Mobile apps are not built or packaged by the Windows desktop/WSL custom build.
    $WindowsCodeFiles = @($CodeFiles | Where-Object { $_ -notmatch '^apps/mobile(?:-nitro)?/' })
    $Tests = @($WindowsCodeFiles | ForEach-Object {
        if ($_ -match '\.(?:test|spec)\.[cm]?[jt]sx?$') { $_ }
        else {
            $Stem = $_ -replace '\.[cm]?[jt]sx?$', ''
            foreach ($Kind in @('', '.browser', '.live')) {
                foreach ($Suffix in @('.test.ts', '.test.tsx', '.spec.ts', '.spec.tsx')) {
                    $Candidate = "$Stem$Kind$Suffix"
                    if (Test-Path -LiteralPath (Join-Path $Worktree $Candidate) -PathType Leaf) { $Candidate }
                }
            }
        }
    } | Sort-Object -Unique)
    $ManualTests = @($Tests | Where-Object { $_ -match '\.(?:browser|live)\.(?:test|spec)\.' })
    $Tests = @($Tests | Where-Object { $_ -notin $ManualTests })
    $Packages = @($ChangedPaths | ForEach-Object {
        if ($_ -match '^((?:apps|packages)/[^/]+)/') { $Matches[1] }
    } | Sort-Object -Unique | Where-Object {
        $_ -notin @('apps/mobile', 'apps/mobile-nitro')
    } | Where-Object {
        $Manifest = Join-Path $Worktree "$_/package.json"
        $ViteConfig = Join-Path $Worktree "$_/vite.config.ts"
        (Test-Path -LiteralPath $Manifest) -and (
            (Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json).scripts.typecheck -or
            ((Test-Path -LiteralPath $ViteConfig) -and (Get-Content -LiteralPath $ViteConfig -Raw) -match '\btypecheck\s*:')
        )
    })

    # Effect lint rules load only through the checkout's own @effect/tsgo Oxlint build; a global copy can be incompatible.
    $ViteConfig = Join-Path $Worktree 'vite.config.ts'
    $EffectTsgo = $null
    if ((Test-Path -LiteralPath $ViteConfig) -and (Get-Content -LiteralPath $ViteConfig -Raw) -match '"effecttsgo/') {
        $TsgoManifest = Join-Path $Worktree 'node_modules/@effect/tsgo/package.json'
        if (!(Test-Path -LiteralPath $TsgoManifest)) { throw "Lint config uses effecttsgo rules but @effect/tsgo is not installed: $TsgoManifest" }
        $TsgoPackage = Get-Content -LiteralPath $TsgoManifest -Raw | ConvertFrom-Json
        $TsgoBin = if ($TsgoPackage.bin -is [string]) { $TsgoPackage.bin } else { $TsgoPackage.bin.'effect-tsgo' }
        $EffectTsgo = Join-Path (Split-Path $TsgoManifest) $TsgoBin
        if (!(Test-Path -LiteralPath $EffectTsgo -PathType Leaf)) { throw "Missing effect-tsgo entry point: $EffectTsgo" }
    }

    function Invoke-PreflightCommand {
        param([string]$Label, [string[]]$Arguments, [switch]$EffectLint)
        Invoke-BuildStep -Label $Label -Action {
            $Prefix = if ($EffectLint -and $EffectTsgo) { 'effect-tsgo vp' } else { 'vp' }
            "$Prefix $($Arguments -join ' ')" | Tee-Object -FilePath $LogPath -Append | Write-Host
            $PSNativeCommandUseErrorActionPreference = $false
            if ($EffectLint -and $EffectTsgo) {
                $PreviousPath = $env:PATH
                $env:PATH = (Join-Path $Worktree 'node_modules/.bin') + [IO.Path]::PathSeparator + $PreviousPath
                try {
                    & node $EffectTsgo vp @Arguments 2>&1 | Tee-Object -FilePath $LogPath -Append | Out-Host
                } finally { $env:PATH = $PreviousPath }
            } else {
                Invoke-WorktreeVp -Worktree $Worktree -Arguments $Arguments 2>&1 | Tee-Object -FilePath $LogPath -Append | Out-Host
            }
            if ($LASTEXITCODE -ne 0) {
                "FAIL: $Label (exit $LASTEXITCODE)" | Tee-Object -FilePath $LogPath -Append | Write-Host
                throw "$Label failed (exit $LASTEXITCODE); see $LogPath"
            }
            "PASS: $Label" | Tee-Object -FilePath $LogPath -Append | Write-Host
        }
    }

    if (Test-Path -LiteralPath $LogPath) {
        $Stem = [IO.Path]::GetFileNameWithoutExtension($LogPath)
        $Extension = [IO.Path]::GetExtension($LogPath)
        $Attempt = 0
        do {
            $Attempt++
            $Archive = Join-Path (Split-Path $LogPath -Parent) ('{0}.attempt-{1:D4}{2}' -f $Stem, $Attempt, $Extension)
        } while (Test-Path -LiteralPath $Archive)
        Move-Item -LiteralPath $LogPath -Destination $Archive
    }
    Set-Content -LiteralPath $LogPath -Encoding utf8NoBOM -Value "Preflight: $BaseRef..HEAD"
    foreach ($File in $ManualTests) {
        "Manual verification not run (browser/live): $File" | Tee-Object -FilePath $LogPath -Append | Write-Host
    }
    $EnvironmentNames = @('ELECTRON_RUN_AS_NODE', 'GH_TOKEN', 'GITHUB_TOKEN')
    $PreviousEnvironment = @{}
    foreach ($Name in $EnvironmentNames) {
        $PreviousEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
    }
    Push-Location $Worktree
    try {
        # Harness flags and operator credentials must not select different fixture behavior.
        foreach ($Name in $EnvironmentNames) {
            [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'Process')
        }
        if ($FormatFiles.Count) {
            foreach ($Batch in (Split-BuildFileArguments -Prefix @('fmt', '--check', '--no-error-on-unmatched-pattern') -Files $FormatFiles)) {
                Invoke-PreflightCommand 'Preflight formatting' $Batch.Arguments
            }
        }
        if ($CodeFiles.Count) {
            foreach ($Batch in (Split-BuildFileArguments -Prefix @('lint', '--report-unused-disable-directives') -Files $CodeFiles)) {
                Invoke-PreflightCommand 'Preflight lint' $Batch.Arguments -EffectLint
            }
        }
        $TypecheckTargets = @($Packages)
        if (@($Files | Where-Object { $_ -like 'scripts/*' }).Count -and (Test-Path 'scripts/tsconfig.json')) {
            $TypecheckTargets += 'scripts'
        }
        # Checkouts whose root lint is type-aware dropped package typecheck scripts; lint whole changed packages so callers are checked too.
        if ($EffectTsgo -and (Get-Content -LiteralPath $ViteConfig -Raw) -match '\btypeCheck\s*:\s*true') {
            # Include workspace packages that depend on a changed package, transitively, so unchanged callers are type-checked.
            $Workspace = @{}
            foreach ($Manifest in @(Get-ChildItem -Path (Join-Path $Worktree 'apps'), (Join-Path $Worktree 'packages') -Filter package.json -Depth 1 -File -ErrorAction SilentlyContinue)) {
                $Dir = [IO.Path]::GetRelativePath($Worktree, $Manifest.DirectoryName) -replace '\\', '/'
                if ($Dir -notmatch '^(?:apps|packages)/[^/]+$') { continue }
                $Json = Get-Content -LiteralPath $Manifest.FullName -Raw | ConvertFrom-Json
                $Deps = foreach ($Field in @('dependencies', 'devDependencies', 'peerDependencies')) {
                    if ($Json.$Field) { $Json.$Field.PSObject.Properties.Name }
                }
                $Workspace[$Dir] = [pscustomobject]@{ Name = $Json.name; Deps = @($Deps) }
            }
            $Affected = [Collections.Generic.HashSet[string]]::new([string[]]@($ChangedPaths | ForEach-Object {
                if ($_ -match '^((?:apps|packages)/[^/]+)/') { $Matches[1] }
            } | Where-Object { $Workspace.ContainsKey($_) }))
            do {
                $Added = $false
                $AffectedNames = @($Affected | ForEach-Object { $Workspace[$_].Name })
                foreach ($Dir in $Workspace.Keys) {
                    if (!$Affected.Contains($Dir) -and @($Workspace[$Dir].Deps | Where-Object { $_ -in $AffectedNames }).Count) {
                        $Added = $Affected.Add($Dir) -or $Added
                    }
                }
            } while ($Added)
            $TypeAwareTargets = @(@($Affected) + @($ChangedPaths | Where-Object { $_ -like 'scripts/*' } | ForEach-Object { 'scripts' }) | Sort-Object -Unique | Where-Object {
                $_ -notin @('apps/mobile', 'apps/mobile-nitro') -and (Test-Path -LiteralPath (Join-Path $Worktree $_) -PathType Container)
            })
            if ($TypeAwareTargets.Count) {
                Invoke-PreflightCommand "Preflight type-aware lint ($($TypeAwareTargets -join ', '))" (@('lint', '--no-error-on-unmatched-pattern') + $TypeAwareTargets) -EffectLint
            }
            $TypecheckTargets = @($Packages)
        }
        if ($TypecheckTargets.Count) {
            $TypecheckArgs = @('run', '--concurrency-limit', '4')
            foreach ($Target in $TypecheckTargets) { $TypecheckArgs += @('--filter', "./$Target") }
            $TypecheckArgs += 'typecheck'
            Invoke-PreflightCommand "Preflight typecheck ($($TypecheckTargets -join ', '))" $TypecheckArgs
        }
        if ($Tests.Count) {
            # Electron's lazy first import can race when test workers install it concurrently.
            Invoke-PreflightCommand 'Preflight Electron runtime' @('run', '--filter', './apps/desktop', 'ensure:electron')
            $TestPrefix = @('test', 'run')
            # Limit concurrent Git subprocesses and file replacement in Windows fixtures.
            if ($IsWindows) { $TestPrefix += @('--maxWorkers', '2') }
            foreach ($Batch in (Split-BuildFileArguments -Prefix $TestPrefix -Files $Tests)) {
                Invoke-PreflightCommand 'Preflight focused tests' $Batch.Arguments
            }
        }
    } finally {
        foreach ($Name in $EnvironmentNames) {
            if ($null -eq $PreviousEnvironment[$Name]) {
                [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'Process')
            } else {
                [Environment]::SetEnvironmentVariable($Name, $PreviousEnvironment[$Name], 'Process')
            }
        }
        Pop-Location
    }
}
