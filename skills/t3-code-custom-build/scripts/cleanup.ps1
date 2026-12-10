function Get-NormalizedCleanupPath {
    param([Parameter(Mandatory)][string]$Path)
    [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
}

function Test-CleanupPathContains {
    param([Parameter(Mandatory)][string]$Parent, [Parameter(Mandatory)][string]$Child)
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $FullParent = Get-NormalizedCleanupPath $Parent
    $FullChild = Get-NormalizedCleanupPath $Child
    $FullChild.Equals($FullParent, $Comparison) -or
        $FullChild.StartsWith("$FullParent$([IO.Path]::DirectorySeparatorChar)", $Comparison)
}

function Test-CleanupPathStrictChild {
    param([Parameter(Mandatory)][string]$Parent, [Parameter(Mandatory)][string]$Child)
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $FullParent = Get-NormalizedCleanupPath $Parent
    $FullChild = Get-NormalizedCleanupPath $Child
    $FullChild.StartsWith("$FullParent$([IO.Path]::DirectorySeparatorChar)", $Comparison)
}

function Test-CleanupPathHasReparsePoint {
    param([Parameter(Mandatory)][string]$Path, [string]$StopAt)
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $Current = Get-NormalizedCleanupPath $Path
    $Stop = if ($StopAt) { Get-NormalizedCleanupPath $StopAt } else { '' }
    while ($Current) {
        if (Test-Path -LiteralPath $Current) {
            $Item = Get-Item -LiteralPath $Current -Force
            if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $true }
        }
        if ($Stop -and $Current.Equals($Stop, $Comparison)) { break }
        $Next = [IO.Path]::GetDirectoryName($Current)
        if (!$Next -or $Next.Equals($Current, $Comparison)) { break }
        $Current = $Next.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    }
    $false
}

function Get-CleanupDataRoots {
    param([string]$MainCheckout)
    if (!$MainCheckout) { return @() }
    $Roots = @((Get-NormalizedCleanupPath (Join-Path $MainCheckout 'release/as-custom')))
    $CommonGit = (git -C $MainCheckout rev-parse --path-format=absolute --git-common-dir 2>$null)
    if ($LASTEXITCODE -eq 0 -and $CommonGit) {
        $Roots += (Get-NormalizedCleanupPath (Join-Path $CommonGit.Trim() 'as-custom'))
    }
    $Roots
}

function Assert-SafeCleanupPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$Cache,
        [string]$MainCheckout,
        [string[]]$DataRoots = @(),
        [string[]]$ProtectedWorktrees = @(),
        [Parameter(Mandatory)][string]$Label
    )
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $Normalized = Get-NormalizedCleanupPath $Path
    if ($MainCheckout -and (Test-CleanupPathContains -Parent $Path -Child $MainCheckout)) {
        throw "Refusing cleanup of $Label overlapping main checkout: $Path"
    }
    if ($Cache -and ((Test-CleanupPathContains -Parent $Cache -Child $Path) -or (Test-CleanupPathContains -Parent $Path -Child $Cache))) {
        throw "Refusing cleanup of $Label overlapping shared cache: $Path"
    }
    if ($DataRoots.Count) {
        $MatchedRoot = @($DataRoots | Where-Object { Test-CleanupPathStrictChild -Parent $_ -Child $Normalized })
        if (!$MatchedRoot.Count) {
            throw "Refusing cleanup of $Label outside custom-build data root: $Path"
        }
        $RunsDir = Get-NormalizedCleanupPath (Join-Path $MatchedRoot[0] 'runs')
        if ($Normalized.Equals($RunsDir, $Comparison)) {
            throw "Refusing cleanup of $Label targeting shared runs root: $Path"
        }
        if (Test-CleanupPathHasReparsePoint -Path $Normalized -StopAt $MainCheckout) {
            throw "Refusing cleanup of $Label traversing symlink or junction: $Path"
        }
    }
    foreach ($Wt in $ProtectedWorktrees) {
        if ($Wt -and ((Test-CleanupPathContains -Parent $Path -Child $Wt) -or (Test-CleanupPathContains -Parent $Wt -Child $Path))) {
            throw "Refusing cleanup of $Label overlapping registered worktree: $Path"
        }
    }
}

function Get-CleanupWorktrees {
    param([Parameter(Mandatory)][string]$GitDir)
    $Entries = @()
    $Current = $null
    foreach ($Line in (git -C $GitDir -c core.quotepath=false worktree list --porcelain)) {
        if ($Line.StartsWith('worktree ')) {
            if ($Current) { $Entries += $Current }
            $Current = @{ Path = $Line.Substring(9); Branch = '' }
        } elseif ($Current -and $Line.StartsWith('branch ')) {
            $Current.Branch = $Line.Substring(7)
        }
    }
    if ($Current) { $Entries += $Current }
    $Entries
}

function Remove-PublishedScratchDirectory {
    param(
        [Parameter(Mandatory)][string]$Scratch,
        [string]$Cache,
        [string]$MainCheckout
    )
    if (!(Test-Path -LiteralPath $Scratch)) { return }
    $DataRoots = @(Get-CleanupDataRoots -MainCheckout $MainCheckout)
    $ProtectedWorktrees = if ($MainCheckout -and (Test-Path -LiteralPath $MainCheckout)) {
        @(Get-CleanupWorktrees -GitDir $MainCheckout | Select-Object -Skip 1 | ForEach-Object { $_.Path })
    } else { @() }
    Assert-SafeCleanupPath -Path $Scratch -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -ProtectedWorktrees $ProtectedWorktrees -Label 'run scratch directory'
    if ($DataRoots.Count -and !@($DataRoots | Where-Object { Test-CleanupPathStrictChild -Parent (Join-Path $_ 'runs') -Child $Scratch }).Count) {
        throw "Refusing cleanup of run scratch directory outside runs root: $Scratch"
    }
    Remove-Item -LiteralPath $Scratch -Recurse -Force
    $Parent = [IO.Path]::GetDirectoryName((Get-NormalizedCleanupPath $Scratch))
    if ($Parent -and [IO.Path]::GetFileName($Parent) -ceq 'runs' -and (Test-Path -LiteralPath $Parent) -and
        !@(Get-ChildItem -LiteralPath $Parent -Force).Count) {
        try { Remove-Item -LiteralPath $Parent -Force } catch { }
    }
}

function Remove-PublishedBuildResources {
    param(
        [Parameter(Mandatory)]$State,
        [Parameter(Mandatory)][scriptblock]$SaveState,
        [switch]$RemoveRunRecord
    )
    if (!$State.ReleaseUrl) { throw 'Publish and verify the release before cleanup' }
    if ($State.RunId -notmatch '^\d{4}_\d{2}_\d{2}_\d{2}_\d{2}$') { throw 'Invalid cleanup run ID' }
    $Name = "t3-as-custom-$($State.RunId.Replace('_', '-'))"
    $Containers = @(docker ps --all --filter "name=^/$Name$" --format '{{.Names}}')
    if ($Containers -ccontains $Name) {
        $Container = docker inspect --format '{{json .}}' $Name | ConvertFrom-Json
        $Mount = @($Container.Mounts | Where-Object { $_.Destination -ceq '/build' })
        if ($Container.Name -cne "/$Name" -or $Container.State.Status -notin @('exited', 'created') -or
            $Container.Config.Env -cnotcontains "BUILD_SHA=$($State.BuildSha)" -or
            $Container.Config.Env -cnotcontains "BUILD_VERSION=$($State.Version)" -or
            $Mount.Count -ne 1 -or $Mount[0].Type -cne 'volume' -or $Mount[0].Name -cne $Name) {
            throw "Refusing cleanup of unverified or active build container: $Name"
        }
        # Persist the verified mount before removal so an interrupted cleanup can finish safely.
        $State.CleanupVolumeVerified = $Name
        & $SaveState
        docker rm $Name | Out-Host
    }
    $Volumes = @(docker volume ls --filter "name=$Name" --format '{{.Name}}')
    if ($Volumes -ccontains $Name) {
        if ($State.CleanupVolumeVerified -cne $Name) { throw "Cannot verify orphaned build volume: $Name" }
        docker volume rm $Name | Out-Host
    }

    $GitSource = if ($State.Repo -and (Test-Path -LiteralPath $State.Repo)) { $State.Repo }
        elseif ($State.Work -and (Test-Path -LiteralPath $State.Work)) { $State.Work }
        else { '' }
    $Worktrees = @(if ($GitSource) { Get-CleanupWorktrees -GitDir $GitSource })
    $MainCheckout = if ($Worktrees.Count) { $Worktrees[0].Path } else { '' }
    $LinkedWorktrees = @(if ($Worktrees.Count -gt 1) { $Worktrees | Select-Object -Skip 1 })
    $DataRoots = @(Get-CleanupDataRoots -MainCheckout $MainCheckout)
    $Cache = if ($State.Cache) { $State.Cache } elseif ($MainCheckout) { Join-Path $MainCheckout 'release/as-custom/cache' } else { '' }
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }

    # Validate all filesystem targets before removing anything so unsafe paths fail without partial cleanup.
    if ($State.Scratch -and (Test-Path -LiteralPath $State.Scratch)) {
        Assert-SafeCleanupPath -Path $State.Scratch -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -Label 'run scratch directory'
        if ($DataRoots.Count -and !@($DataRoots | Where-Object { Test-CleanupPathStrictChild -Parent (Join-Path $_ 'runs') -Child $State.Scratch }).Count) {
            throw "Refusing cleanup of run scratch directory outside runs root: $($State.Scratch)"
        }
    }

    $RegisteredScratchWorktrees = @()
    if ($State.Scratch) {
        $RegistryFile = Join-Path $State.Scratch 'scratch-worktrees.txt'
        if (Test-Path -LiteralPath $RegistryFile -PathType Leaf) {
            $RegisteredScratchWorktrees = @(Get-Content -LiteralPath $RegistryFile | Where-Object { $_.Trim() } | ForEach-Object { Get-NormalizedCleanupPath $_.Trim() })
        }
    }
    $ScratchWorktreesToRemove = @()
    if ($MainCheckout -and $State.Scratch) {
        foreach ($Wt in $LinkedWorktrees) {
            if (Test-CleanupPathStrictChild -Parent $State.Scratch -Child $Wt.Path) {
                $NormalizedWt = Get-NormalizedCleanupPath $Wt.Path
                if (!@($RegisteredScratchWorktrees | Where-Object { $_.Equals($NormalizedWt, $Comparison) }).Count) {
                    throw "Refusing cleanup of unrecorded worktree under scratch: $($Wt.Path)"
                }
                Assert-SafeCleanupPath -Path $Wt.Path -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -Label 'scratch worktree'
                if (git -C $Wt.Path status --porcelain) { throw "Refusing cleanup of dirty scratch worktree: $($Wt.Path)" }
                $ScratchWorktreesToRemove += $Wt.Path
            }
        }
    }

    $RemoveWork = $false
    if ($State.Work -and (Test-Path -LiteralPath $State.Work)) {
        Assert-SafeCleanupPath -Path $State.Work -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -Label 'build worktree'
        $NormalizedWork = Get-NormalizedCleanupPath $State.Work
        $Match = @($LinkedWorktrees | Where-Object { (Get-NormalizedCleanupPath $_.Path).Equals($NormalizedWork, $Comparison) })
        if (!$Match.Count) { throw "Refusing cleanup of unverified build worktree: $($State.Work)" }
        if (git -C $State.Work status --porcelain) { throw "Refusing cleanup of dirty build worktree: $($State.Work)" }
        if ((git -C $State.Work rev-parse HEAD).Trim() -cne $State.BuildSha) {
            throw "Refusing cleanup of build worktree with mismatched HEAD: $($State.Work)"
        }
        if ($State.BuildBranch -and $Match[0].Branch -and $Match[0].Branch -cne "refs/heads/$($State.BuildBranch)") {
            throw "Refusing cleanup of build worktree on unexpected branch: $($Match[0].Branch)"
        }
        $RemoveWork = $true
    }

    $RemovingWorktrees = @($ScratchWorktreesToRemove | ForEach-Object { Get-NormalizedCleanupPath $_ })
    if ($RemoveWork) { $RemovingWorktrees += (Get-NormalizedCleanupPath $State.Work) }
    $RemainingWorktrees = @($LinkedWorktrees | Where-Object {
        $WtNorm = Get-NormalizedCleanupPath $_.Path
        !@($RemovingWorktrees | Where-Object { $_.Equals($WtNorm, $Comparison) }).Count
    } | ForEach-Object { $_.Path })

    $RemoveOut = $false
    if ($State.Out -and (Test-Path -LiteralPath $State.Out)) {
        Assert-SafeCleanupPath -Path $State.Out -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -ProtectedWorktrees $RemainingWorktrees -Label 'build artifacts'
        if ([IO.Path]::GetFileName((Get-NormalizedCleanupPath $State.Out)) -cne $State.RunId) {
            throw "Refusing cleanup of build artifacts with unexpected directory name: $($State.Out)"
        }
        $RemoveOut = $true
    }

    $RemoveScratchContents = $false
    if ($State.Scratch -and (Test-Path -LiteralPath $State.Scratch)) {
        Assert-SafeCleanupPath -Path $State.Scratch -Cache $Cache -MainCheckout $MainCheckout -DataRoots $DataRoots -ProtectedWorktrees $RemainingWorktrees -Label 'run scratch directory'
        if ($DataRoots.Count -and !@($DataRoots | Where-Object { Test-CleanupPathStrictChild -Parent (Join-Path $_ 'runs') -Child $State.Scratch }).Count) {
            throw "Refusing cleanup of run scratch directory outside runs root: $($State.Scratch)"
        }
        $RemoveScratchContents = $true
    }

    foreach ($WtPath in $ScratchWorktreesToRemove) {
        git -C $MainCheckout worktree remove $WtPath | Out-Host
    }
    if ($RemoveWork) {
        git -C $MainCheckout worktree remove $State.Work | Out-Host
    }
    if ($RemoveOut) {
        Remove-Item -LiteralPath $State.Out -Recurse -Force
    }
    if ($RemoveScratchContents) {
        foreach ($Entry in (Get-ChildItem -LiteralPath $State.Scratch -Force)) {
            if ($Entry.Name -in @('run.json', 'run.json.lock')) { continue }
            Remove-Item -LiteralPath $Entry.FullName -Recurse -Force
        }
    }

    $State.CleanupPending = $false
    & $SaveState
    if ($RemoveRunRecord -and $RemoveScratchContents) {
        $RunRecord = Join-Path $State.Scratch 'run.json'
        if (Test-Path -LiteralPath $RunRecord -PathType Leaf) { Remove-Item -LiteralPath $RunRecord -Force }
    }
    Write-Host "Cleaned published build resources: $Name (worktree, artifacts, and scratch cleaned; shared cache retained)"
}
