<#
.SYNOPSIS
    校验测试问题报告目录是否符合 test-report 输出规范。

.DESCRIPTION
    检查项：
      1. 文件名 <级别>-<功能类别>-<简要描述>-<状态>.md，四段用半角 - 分隔，长度 <= 60，非保留名；
      2. 状态在固定枚举内；H1 与文件名一致；元信息「当前状态」与文件名状态一致；
      3. 问题级别为 P0-P3 且与文件名一致；
      4. 七个必填二级标题齐全、顺序正确、内容非空，且不重复；
      5. 无 {{占位符}}、无 TBD / 待补充；
      6. 截图必须存在、必须是本地相对路径；同级 截图/ 与父级 ../截图/ 两种写法都认；
      7. 「初步定位」要写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）并给出可核查依据。

    元信息「当前状态」兼容两种写法，都参与枚举与一致性检查：
      | 当前状态 | 待修复 |
      - 当前状态：待修复

    默认递归扫描目录下的 .md，跳过 README / AGENT_PROMPT / 问题模板 / 以下划线或「模板」「示例」开头的文件。
    本文件以 UTF-8 BOM 保存，PowerShell 7 与 Windows PowerShell 5.1 都能正确读取中文；
    用 5.1 运行时脚本默认被执行策略拦截，需要加 -ExecutionPolicy Bypass。

.PARAMETER Path
    输出目录，或包含多轮批次的上级目录。默认 test。

.PARAMETER Fix
    自动修可确定的问题：H1 与文件名不一致时改成文件名；报告在子目录、截图实际在父级 截图/ 而链接漏写 ../ 时补上前缀。
    改完会用新内容重新校验；仍存在的其他问题照常报错。

.EXAMPLE
    pwsh -NoProfile -File ./校验.ps1 -Path test/首轮

.EXAMPLE
    pwsh -NoProfile -File ./校验.ps1 -Path test -Fix
#>
[CmdletBinding()]
param(
    [string]$Path = "test",
    [switch]$Fix
)

$ErrorActionPreference = "Stop"

# 文件名：级别 + 功能类别(2-20) + 简要描述(8-20) + 状态；段内禁止分隔符、空格与非法字符
$namePattern = '^(?<level>P[0-3])-(?<category>[^\s\\/:*?"<>|-]{2,20})-(?<desc>[^\s\\/:*?"<>|-]{8,20})-(?<status>待修复|修复中|待验证|已验证|已关闭|不修复|延期)\.md$'
$required = @("问题级别", "文件目录", "问题描述", "预期结果", "实际结果", "初步定位", "问题截图")
$statusValues = @("待修复", "修复中", "待验证", "已验证", "已关闭", "不修复", "延期")
$reservedNames = '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$'
$excludeNames = '^(README|AGENT_PROMPT|问题模板|_|模板|示例)'
$positionValues = @("前端", "后端", "前后端都有", "需求或产品", "待确认")

<#
.SYNOPSIS
    以 UTF-8 BOM 写回 Markdown 报告。
.DESCRIPTION
    Windows PowerShell 5.1 读取无 BOM 的 UTF-8 会按 ANSI 解码导致中文乱码，
    因此修复写回统一带 BOM；pwsh 7 同样能正常读取。
#>
function Write-ReportText {
    param([string]$File, [string]$Text)
    [System.IO.File]::WriteAllText($File, $Text, [System.Text.UTF8Encoding]::new($true))
}

<#
.SYNOPSIS
    把截图链接解析成实际文件路径。
.DESCRIPTION
    两种合法写法都支持：报告同级 截图/x.png、报告在子目录时 ../截图/x.png。
    先按「相对报告目录」解析；报告在子目录时再按「相对父目录、去掉 ../ 前缀」解析，
    这样历史上漏写 ../ 的报告也能识别（-Fix 会把漏写的前缀补上）。
.RETURNS
    命中的绝对路径；都不存在时返回 $null。
#>
function Resolve-ScreenshotPath {
    param([string]$ReportDir, [string]$Link)
    $local = $Link
    try { $local = [System.Uri]::UnescapeDataString($Link) } catch { $local = $Link }
    $local = $local -replace '^\./', ''
    $candidates = [System.Collections.Generic.List[string]]::new()
    try { $candidates.Add([System.IO.Path]::GetFullPath([System.IO.Path]::Combine($ReportDir, $local))) } catch { }
    $parent = [System.IO.Path]::GetDirectoryName($ReportDir)
    if ($parent) {
        $relative = $local -replace '^(\.\./)+', ''
        try { $candidates.Add([System.IO.Path]::GetFullPath([System.IO.Path]::Combine($parent, $relative))) } catch { }
    }
    foreach ($candidate in $candidates) {
        if ([System.IO.File]::Exists($candidate)) { return $candidate }
    }
    return $null
}

<#
.SYNOPSIS
    读出元信息「当前状态」。
.DESCRIPTION
    依次尝试表格写法 | 当前状态 | x | 与列表写法 - 当前状态：x（列表符与冒号允许全角/半角）。
    都匹配不到时返回 $null，由调用方决定报错或跳过。
#>
function Get-ReportStatus {
    param([string]$Text)
    $table = [regex]::Match($Text, '(?m)^\|\s*当前状态\s*\|\s*(?<status>[^|\r\n]+?)\s*\|')
    if ($table.Success) {
        return [pscustomobject]@{ Value = $table.Groups['status'].Value.Trim(); Form = 'table' }
    }
    $list = [regex]::Match($Text, '(?m)^[ \t]*(?:[-*][ \t]+)?当前状态[ \t]*[:：][ \t]*(?<status>.+?)[ \t]*$')
    if ($list.Success) {
        return [pscustomobject]@{ Value = $list.Groups['status'].Value.Trim(); Form = 'list' }
    }
    return $null
}

<#
.SYNOPSIS
    把「当前状态」的值改成指定状态。
.RETURNS
    替换后的文本；找不到该字段时返回 $null。
#>
function Set-ReportStatus {
    param([string]$Text, [string]$Status)
    $table = [regex]::Match($Text, '(?m)^\|\s*当前状态\s*\|\s*(?<status>[^|\r\n]+?)\s*\|')
    if ($table.Success) {
        $group = $table.Groups['status']
        return $Text.Substring(0, $group.Index) + $Status + $Text.Substring($group.Index + $group.Length)
    }
    $list = [regex]::Match($Text, '(?m)^[ \t]*(?:[-*][ \t]+)?当前状态[ \t]*[:：][ \t]*(?<status>.+?)[ \t]*$')
    if ($list.Success) {
        $group = $list.Groups['status']
        return $Text.Substring(0, $group.Index) + $Status + $Text.Substring($group.Index + $group.Length)
    }
    return $null
}

<#
.SYNOPSIS
    把报告的 H1 改成指定标题。
.RETURNS
    替换后的文本；没有 H1 时返回 $null。
#>
function Set-ReportHeading {
    param([string]$Text, [string]$Heading)
    $h1 = [regex]::Match($Text, '(?m)^#[ \t]+.+?[ \t]*$')
    if (-not $h1.Success) { return $null }
    return $Text.Substring(0, $h1.Index) + "# $Heading" + $Text.Substring($h1.Index + $h1.Length)
}

<#
.SYNOPSIS
    从「初步定位」里取责任方，用于末尾汇总。
.DESCRIPTION
    先匹配更长的「前后端都有」「需求或产品」，避免被「前端」「后端」抢先命中。
#>
function Get-PositionOwner {
    param([string]$Text)
    $match = [regex]::Match($Text, '前后端都有|需求或产品|前端|后端|待确认')
    if ($match.Success) { return $match.Value }
    return '未写'
}

<#
.SYNOPSIS
    检查一份报告，并在 -Fix 时修改可确定的项。
.PARAMETER Text
    报告全文。
.PARAMETER Name
    文件名（含 .md）。
.PARAMETER ReportDir
    文件所在目录，用于解析截图与判断是否在子目录。
.PARAMETER Fix
    是否自动修 H1 与漏写的截图 ../ 前缀。
.RETURNS
    Errors / Fixes / Text（可能已修复的全文）/ Level / Status / Position。
#>
function Invoke-ReportChecks {
    param(
        [string]$Text,
        [string]$Name,
        [string]$ReportDir,
        [switch]$Fix
    )
    $errors = [System.Collections.Generic.List[string]]::new()
    $fixes = [System.Collections.Generic.List[string]]::new()
    $base = [System.IO.Path]::GetFileNameWithoutExtension($Name)
    $nameMatch = [regex]::Match($Name, $namePattern)

    if ($Name.Length -gt 60) {
        $errors.Add("文件名过长（$($Name.Length) 字符，含 .md 不得超过 60）：$Name")
    }
    if (-not $nameMatch.Success) {
        $errors.Add("文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.md；功能类别 2–20 个字符、描述 8–20 个字符，状态取 待修复/修复中/待验证/已验证/已关闭/不修复/延期；不能含空格、- 或非法字符")
    }
    if ($base -match '[. ]$' -or $base -match '\.\.') {
        $errors.Add("文件名不能以点/空格结尾，也不能含连续点")
    }
    if ($base -match $reservedNames) {
        $errors.Add("文件名使用了 Windows 保留名：$base")
    }

    # H1 必须与文件名（去掉 .md）一致；-Fix 直接改成文件名
    $h1 = [regex]::Match($Text, '(?m)^#[ \t]+(.+?)[ \t]*$')
    if (-not $h1.Success) {
        $errors.Add("缺少 H1 标题")
    } elseif ($h1.Groups[1].Value.Trim() -ne $base) {
        $oldHeading = $h1.Groups[1].Value.Trim()
        if ($Fix) {
            $patched = Set-ReportHeading -Text $Text -Heading $base
            if ($patched) {
                $Text = $patched
                $fixes.Add("H1 已改为「$base」（原「$oldHeading」）")
            } else {
                $errors.Add("H1 与文件名不一致，且自动修改失败：H1=「$oldHeading」，文件名=「$base」")
            }
        } else {
            $errors.Add("H1 与文件名不一致：H1=「$oldHeading」，文件名=「$base」")
        }
    }

    if ($Text -match '\{\{|\}\}|\bTBD\b|待补充') {
        $errors.Add("仍含占位符、TBD 或「待补充」")
    }

    # 收集二级标题及其内容，用于检查必填段与顺序
    $headings = [regex]::Matches($Text, '(?m)^##[ \t]+(.+?)[ \t]*$')
    $sections = [System.Collections.Generic.Dictionary[string, string]]::new()
    $duplicated = [System.Collections.Generic.List[string]]::new()
    for ($i = 0; $i -lt $headings.Count; $i++) {
        $title = $headings[$i].Groups[1].Value.Trim()
        $start = $headings[$i].Index + $headings[$i].Length
        $end = if ($i + 1 -lt $headings.Count) { $headings[$i + 1].Index } else { $Text.Length }
        $body = $Text.Substring($start, $end - $start).Trim()
        if ($sections.ContainsKey($title)) {
            if (-not $duplicated.Contains($title)) { $duplicated.Add($title) }
        } else {
            $sections[$title] = $body
        }
    }

    foreach ($key in $required) {
        if (-not $sections.ContainsKey($key)) {
            $errors.Add("缺少二级标题：## $key")
        } elseif ([string]::IsNullOrWhiteSpace($sections[$key])) {
            $errors.Add("内容为空：## $key")
        }
    }
    foreach ($key in $duplicated) {
        $errors.Add("二级标题重复：## $key")
    }

    $ordered = @($headings | ForEach-Object { $_.Groups[1].Value.Trim() } | Where-Object { $required -contains $_ })
    if (($ordered -join '|') -ne ($required -join '|')) {
        $errors.Add("二级标题顺序应为：" + ($required -join " → "))
    }

    # 问题级别必须是 P0-P3，且与文件名级别一致
    if ($sections.ContainsKey("问题级别")) {
        $levelMatch = [regex]::Match($sections["问题级别"], '^\s*(?:\*\*)?(?<level>P[0-3])')
        if (-not $levelMatch.Success) {
            $errors.Add("「问题级别」未写 P0–P3")
        } elseif ($nameMatch.Success -and $levelMatch.Groups["level"].Value -ne $nameMatch.Groups["level"].Value) {
            $errors.Add("问题级别与文件名不一致：正文 $($levelMatch.Groups['level'].Value)，文件名 $($nameMatch.Groups['level'].Value)")
        }
    }

    # 元信息「当前状态」：表格与列表两种写法都认；值必须在枚举内且与文件名状态一致
    $meta = Get-ReportStatus -Text $Text
    $hasMetaTable = $Text -match '(?m)^\|\s*字段\s*\|'
    if ($meta) {
        if (-not ($statusValues -contains $meta.Value)) {
            $errors.Add("元信息「当前状态」不在枚举内：$($meta.Value)；只能是 待修复/修复中/待验证/已验证/已关闭/不修复/延期")
        } elseif ($nameMatch.Success -and $meta.Value -ne $nameMatch.Groups['status'].Value) {
            $expected = $nameMatch.Groups['status'].Value
            $patched = Set-ReportStatus -Text $Text -Status $expected
            if ($Fix -and $patched) {
                $Text = $patched
                $fixes.Add("元信息「当前状态」：「$($meta.Value)」→「$expected」")
            } else {
                $errors.Add("元信息「当前状态」与文件名状态不一致：元信息 $($meta.Value)，文件名 $expected")
            }
        }
    } elseif ($hasMetaTable) {
        $errors.Add("元信息表缺少「当前状态」行；表格写成 | 当前状态 | 待修复 |，或列表写成 - 当前状态：待修复")
    }

    # 「初步定位」：要给出责任方与可核查依据，不能只复述现象
    if ($sections.ContainsKey("初步定位")) {
        $position = $sections["初步定位"]
        if ($position -notmatch '前端|后端|需求|产品|待确认') {
            $errors.Add("「初步定位」没写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）")
        }
        if ($position -notmatch '依据|证据|源码|接口|响应|日志|返回|报错') {
            $errors.Add("「初步定位」没给判定依据（接口响应关键字段、源码路径:行号或日志原文）")
        }
    }

    # 截图：本地相对路径且文件真实存在；同级与父级两种写法都认；无图必须写原因
    if ($sections.ContainsKey("问题截图")) {
        $shot = $sections["问题截图"]
        $images = [regex]::Matches($shot, '!\[[^\]]*\]\(([^)]+)\)')
        if ($images.Count -eq 0) {
            if ($shot -notmatch '未截图说明\s*[:：]\s*\S+') {
                $errors.Add("「问题截图」没有图片，也没有「未截图说明：原因」")
            }
        } else {
            foreach ($img in $images) {
                $link = $img.Groups[1].Value.Trim().Trim('<', '>')
                if ($link -match '^https?://') {
                    $errors.Add("截图必须保存到本地 截图/ 目录，不能使用网络链接：$link")
                    continue
                }

                # 双解析：先按报告同级解析，报告在子目录时再按父级解析；命中即通过
                if (Resolve-ScreenshotPath -ReportDir $ReportDir -Link $link) {
                    # -Fix 顺手把「漏写 ../ 但文件在父级」的链接规范成 ../ 写法，统一目录结构
                    $normalized = $link -replace '^\./', ''
                    if ($Fix -and $normalized -notmatch '^\.\./') {
                        $sameLevel = $null
                        try { $sameLevel = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($ReportDir, $normalized)) } catch { }
                        $parent = [System.IO.Path]::GetDirectoryName($ReportDir)
                        if (-not $sameLevel -or -not [System.IO.File]::Exists($sameLevel)) {
                            if ($parent -and [System.IO.File]::Exists([System.IO.Path]::Combine($parent, $normalized))) {
                                $Text = $Text.Replace($link, "../$normalized")
                                $fixes.Add("截图路径：$link → ../$normalized")
                            }
                        }
                    }
                    continue
                }

                $errors.Add("截图不存在：$link；报告同级写成 ./截图/xxx.png，报告在子目录时写成 ../截图/xxx.png")
            }
        }
    }

    $positionOwner = '未写'
    if ($sections.ContainsKey("初步定位")) {
        $positionOwner = Get-PositionOwner -Text $sections["初步定位"]
    }

    return [pscustomobject]@{
        Errors   = @($errors)
        Fixes    = @($fixes)
        Text     = $Text
        Level    = if ($nameMatch.Success) { $nameMatch.Groups['level'].Value } else { '' }
        Status   = if ($nameMatch.Success) { $nameMatch.Groups['status'].Value } else { '' }
        Position = $positionOwner
    }
}

<#
.SYNOPSIS
    把计数表格式化成「P1 3 条；P2 5 条」，全零时返回「无」。
#>
function Format-Counts {
    param([hashtable]$Counts, [string[]]$Order)
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($key in $Order) {
        if ($Counts.ContainsKey($key) -and $Counts[$key] -gt 0) {
            $parts.Add("$key $($Counts[$key]) 条")
        }
    }
    if ($parts.Count -eq 0) { return "无" }
    return ($parts -join "；")
}

$resolved = Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue
if (-not $resolved) {
    Write-Host "目录不存在：$Path" -ForegroundColor Red
    exit 1
}

$files = @(Get-ChildItem -LiteralPath $resolved.Path -Recurse -File -Filter *.md |
    Where-Object { $_.Name -notmatch $excludeNames })

if ($files.Count -eq 0) {
    Write-Host "未找到待校验的 .md 文件：$($resolved.Path)" -ForegroundColor Yellow
    exit 1
}

$passed = 0
$failed = 0
$skipped = 0
$fixedFiles = 0
$levelCount = @{}
$statusCount = @{}
$positionCount = @{}

foreach ($file in $files) {
    $name = $file.Name
    $text = [System.IO.File]::ReadAllText($file.FullName)
    if ($null -eq $text) { $text = "" }

    # 旧版示例文件直接跳过
    if ($text -match '^\s*#\s*旧版示例') {
        $skipped++
        continue
    }

    $outcome = Invoke-ReportChecks -Text $text -Name $name -ReportDir $file.DirectoryName -Fix:$Fix

    # -Fix 且确有可修项：写回后重新检查，输出最终结论
    if ($Fix -and $outcome.Fixes.Count -gt 0) {
        Write-ReportText -File $file.FullName -Text $outcome.Text
        $fixedFiles++
        Write-Host "FIX   $name" -ForegroundColor Yellow
        foreach ($fixItem in $outcome.Fixes) { Write-Host "      ~ $fixItem" -ForegroundColor Yellow }
        $outcome = Invoke-ReportChecks -Text $outcome.Text -Name $name -ReportDir $file.DirectoryName
    }

    if ($outcome.Level) { $levelCount[$outcome.Level] = $levelCount[$outcome.Level] + 1 }
    if ($outcome.Status) { $statusCount[$outcome.Status] = $statusCount[$outcome.Status] + 1 }
    $positionCount[$outcome.Position] = $positionCount[$outcome.Position] + 1

    if ($outcome.Errors.Count -gt 0) {
        Write-Host "FAIL  $name" -ForegroundColor Red
        foreach ($errorItem in $outcome.Errors) { Write-Host "      - $errorItem" -ForegroundColor Red }
        $failed++
    } else {
        Write-Host "PASS  $name" -ForegroundColor Green
        $passed++
    }
}

Write-Host ""
Write-Host "共校验 $($files.Count) 个文件：通过 $passed，失败 $failed，跳过 $skipped" -ForegroundColor Cyan
if ($fixedFiles -gt 0) {
    Write-Host "已自动修正 $fixedFiles 个文件（-Fix）；请重跑一次确认全部通过" -ForegroundColor Yellow
}
Write-Host ""
Write-Host "汇总（可直接贴进最终回复）：" -ForegroundColor Cyan
Write-Host ("级别：" + (Format-Counts -Counts $levelCount -Order @('P0', 'P1', 'P2', 'P3')))
Write-Host ("状态：" + (Format-Counts -Counts $statusCount -Order $statusValues))
Write-Host ("定位：" + (Format-Counts -Counts $positionCount -Order ($positionValues + '未写')))

if ($failed -gt 0) { exit 1 }
