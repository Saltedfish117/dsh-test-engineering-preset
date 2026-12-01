<#
.SYNOPSIS
    改一份测试问题报告的状态，并同步文件名、H1 与元信息。

.DESCRIPTION
    报告状态变化时，文件名、H1、元信息「当前状态」三处必须一起改，手工改容易漏。
    本脚本一次完成：
      1. 文件名最后一段状态改成 -Status；
      2. H1 改成新文件名（去掉 .md）；
      3. 元信息「当前状态」改成新状态（表格与列表两种写法都支持；没有该字段时给出提示，不改）。
    写入统一用 UTF-8 BOM，避免 Windows PowerShell 5.1 读中文乱码。
    不覆盖已存在的目标文件；写临时文件成功后才替换，失败不破坏原文件。

.PARAMETER Path
    单个报告的路径（.md）。

.PARAMETER Status
    目标状态：待修复 / 修复中 / 待验证 / 已验证 / 已关闭 / 不修复 / 延期。

.PARAMETER DryRun
    只打印将要做的修改，不写文件。

.EXAMPLE
    pwsh -NoProfile -File ./改名.ps1 -Path "test/首轮/P1-订单列表-金额列错位-待修复.md" -Status 待验证

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File ./改名.ps1 -Path "test/首轮/P1-订单列表-金额列错位-待修复.md" -Status 已验证 -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Status,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$statusValues = @("待修复", "修复中", "待验证", "已验证", "已关闭", "不修复", "延期")
$statusTokens = '待修复|修复中|待验证|已验证|已关闭|不修复|延期'
$namePattern = "^(?<head>.+)-(?<status>$statusTokens)\.md$"

if (-not ($statusValues -contains $Status)) {
    Write-Host "目标状态不在枚举内：$Status；只能是 $($statusValues -join ' / ')" -ForegroundColor Red
    exit 1
}

$resolved = Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue
if (-not $resolved) {
    Write-Host "文件不存在：$Path" -ForegroundColor Red
    exit 1
}

$file = Get-Item -LiteralPath $resolved.Path
if ($file.PSIsContainer -or $file.Extension -ne '.md') {
    Write-Host "只处理单个 .md 报告：$($file.FullName)" -ForegroundColor Red
    exit 1
}

$nameMatch = [regex]::Match($file.Name, $namePattern)
if (-not $nameMatch.Success) {
    Write-Host "文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.md：$($file.Name)" -ForegroundColor Red
    Write-Host "先跑 校验.ps1 把文件名修好，再改状态。" -ForegroundColor Yellow
    exit 1
}

$oldStatus = $nameMatch.Groups['status'].Value
$newName = $nameMatch.Groups['head'].Value + '-' + $Status + '.md'
$newBase = [System.IO.Path]::GetFileNameWithoutExtension($newName)
$newPath = [System.IO.Path]::Combine($file.DirectoryName, $newName)

if ($newPath -ne $file.FullName -and (Test-Path -LiteralPath $newPath)) {
    Write-Host "目标文件已存在，不覆盖：$newPath" -ForegroundColor Red
    exit 1
}

$text = [System.IO.File]::ReadAllText($file.FullName)
$changes = [System.Collections.Generic.List[string]]::new()

# 1) 文件名
if ($newPath -ne $file.FullName) {
    $changes.Add("文件名：$($file.Name) → $newName")
} else {
    Write-Host "文件名已是目标状态：$($file.Name)" -ForegroundColor Yellow
}

# 2) H1：改成新文件名，并顺手修好历史遗留的 H1 不一致
$h1 = [regex]::Match($text, '(?m)^#[ \t]+(.+?)[ \t]*$')
if (-not $h1.Success) {
    Write-Host "缺少 H1 标题，先补标题再改名：$($file.Name)" -ForegroundColor Red
    exit 1
}
$oldHeading = $h1.Groups[1].Value.Trim()
if ($oldHeading -ne $newBase) {
    $changes.Add("H1：「$oldHeading」→「$newBase」")
    $text = $text.Substring(0, $h1.Index) + "# $newBase" + $text.Substring($h1.Index + $h1.Length)
}

# 3) 元信息「当前状态」：表格优先，其次列表；两者都没有时只提示
$tableMatch = [regex]::Match($text, '(?m)^\|\s*当前状态\s*\|\s*(?<status>[^|\r\n]+?)\s*\|')
$listMatch = [regex]::Match($text, '(?m)^[ \t]*(?:[-*][ \t]+)?当前状态[ \t]*[:：][ \t]*(?<status>.+?)[ \t]*$')
$hasMetaTable = $text -match '(?m)^\|\s*字段\s*\|'

if ($tableMatch.Success) {
    $oldValue = $tableMatch.Groups['status'].Value.Trim()
    if ($oldValue -ne $Status) {
        $group = $tableMatch.Groups['status']
        $text = $text.Substring(0, $group.Index) + $Status + $text.Substring($group.Index + $group.Length)
        $changes.Add("元信息「当前状态」（表格）：「$oldValue」→「$Status」")
    }
} elseif ($listMatch.Success) {
    $oldValue = $listMatch.Groups['status'].Value.Trim()
    if ($oldValue -ne $Status) {
        $group = $listMatch.Groups['status']
        $text = $text.Substring(0, $group.Index) + $Status + $text.Substring($group.Index + $group.Length)
        $changes.Add("元信息「当前状态」（列表）：「$oldValue」→「$Status」")
    }
} elseif ($hasMetaTable) {
    Write-Host "元信息表存在但没有「当前状态」行；改名后请补一行：| 当前状态 | $Status |" -ForegroundColor Yellow
} else {
    Write-Host "没有元信息「当前状态」字段，只同步文件名与 H1；如需记录，可加一行：- 当前状态：$Status" -ForegroundColor Yellow
}

if ($changes.Count -eq 0) {
    Write-Host "无需修改：$($file.Name)" -ForegroundColor Green
    exit 0
}

if ($DryRun) {
    Write-Host "DryRun，不写文件：" -ForegroundColor Yellow
    foreach ($change in $changes) { Write-Host "  ~ $change" }
    exit 0
}

# 先写临时文件，成功后再换成新文件名并删除旧文件；任何一步失败都不会留下半截内容
$encoding = [System.Text.UTF8Encoding]::new($true)
if ($newPath -ne $file.FullName) {
    $tmpPath = "$newPath.tmp"
    [System.IO.File]::WriteAllText($tmpPath, $text, $encoding)
    Move-Item -LiteralPath $tmpPath -Destination $newPath
    Remove-Item -LiteralPath $file.FullName -Force
} else {
    [System.IO.File]::WriteAllText($file.FullName, $text, $encoding)
}

Write-Host "DONE  $($file.Name) → $(if ($newPath -ne $file.FullName) { $newName } else { '文件名不变' })" -ForegroundColor Green
foreach ($change in $changes) { Write-Host "      ~ $change" -ForegroundColor Green }
Write-Host "建议再跑一次 校验.ps1 确认状态一致。" -ForegroundColor Cyan
