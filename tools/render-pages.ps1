<#
    render-pages.ps1 · 把 pages.spec.json 排成真实 JPEG 页面（GDI+，零依赖）

    由 make-fixtures.js 调用，一般不单独跑。
      -Spec <json>  版面清单  [{file,w,h,r:[[text,x,baseline,size],...]}]
      -Out  <dir>   输出目录（写 <file>.jpg）
      -Quality <n>  JPEG 质量
      -Profiles <json>  可选：渲染完后从落盘的 JPEG 反测墨迹剖面，写到这里
      -ProfileW <n>     剖面降采样宽度（默认 160，须与脚本里的 PROF_W 一致）

    为什么先做一次标定：GDI+ 的 DrawString 按「版面矩形顶边」定位，而合成样本的真值框
    是按「基线」定义的（基线上方 0.718em 为行顶）。不同字体的内部行距会让两者差一截，
    所以先用一行探针量出墨迹顶/底相对 y 的实际比例，再反推每行该传的 y。
#>
param(
    [Parameter(Mandatory = $true)][string]$Spec,
    [Parameter(Mandatory = $true)][string]$Out,
    [int]$Quality = 94,
    [string]$Profiles = '',
    [int]$ProfileW = 160
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$HELV_ASC = 0.718
$HELV_DESC = 0.207

function Get-InkFractions {
    # 在 size=100 的小画布上画一行混合大小写文字，扫出墨迹顶/底相对 y 的比例
    $probeSize = 100
    $bmp = New-Object System.Drawing.Bitmap 520, 300
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
    $g.Clear([System.Drawing.Color]::White)
    $fmt = [System.Drawing.StringFormat]::GenericTypographic
    $font = New-Object System.Drawing.Font('Arial', [single]$probeSize, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $y = 20.0
    $g.DrawString('Hhlpqgy Atzy 0123', $font, [System.Drawing.Brushes]::Black, [System.Drawing.PointF]::new(4.0, [single]$y), $fmt)

    $rect = New-Object System.Drawing.Rectangle 0, 0, $bmp.Width, $bmp.Height
    $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $stride = [Math]::Abs($data.Stride)
    $buf = New-Object byte[] ($stride * $bmp.Height)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $buf, 0, $buf.Length)
    $bmp.UnlockBits($data)

    $first = -1; $last = -1
    for ($row = 0; $row -lt $bmp.Height; $row++) {
        $dark = $false
        $base = $row * $stride
        for ($col = 0; $col -lt $stride; $col += 3) {
            if ($buf[$base + $col] -lt 128) { $dark = $true; break }
        }
        if ($dark) { if ($first -lt 0) { $first = $row }; $last = $row }
    }
    $g.Dispose(); $bmp.Dispose(); $font.Dispose()
    if ($first -lt 0) { throw 'probe rendered no ink' }
    return @(
        (($first - $y) / $probeSize),
        (($last + 1 - $y) / $probeSize)
    )
}

$inkTopFrac, $inkBotFrac = Get-InkFractions
Write-Output ("calibrated inkTopFrac={0:N4} inkBotFrac={1:N4}" -f $inkTopFrac, $inkBotFrac)

if (-not (Test-Path -LiteralPath $Out)) { New-Item -ItemType Directory -Path $Out -Force | Out-Null }
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)

$pages = Get-Content -LiteralPath $Spec -Raw -Encoding UTF8 | ConvertFrom-Json
$fonts = @{}
$black = [System.Drawing.Brushes]::Black
$fmt = [System.Drawing.StringFormat]::GenericTypographic
$n = 0

foreach ($pg in $pages) {
    $bmp = New-Object System.Drawing.Bitmap ([int]$pg.w), ([int]$pg.h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
    $g.Clear([System.Drawing.Color]::White)

    foreach ($run in $pg.r) {
        $text = [string]$run[0]
        $x = [single]$run[1]
        $baseline = [single]$run[2]
        $size = [single]$run[3]
        $key = [int]($size * 10)
        if (-not $fonts.ContainsKey($key)) {
            $fonts[$key] = New-Object System.Drawing.Font('Arial', $size, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
        }
        # 目标：让真实墨迹顶落在 baseline - 0.718*size 上
        $y = ($baseline - $HELV_ASC * $size) - $inkTopFrac * $size
        $g.DrawString($text, $fonts[$key], $black, [System.Drawing.PointF]::new($x, $y), $fmt)
    }

    $g.Dispose()
    $bmp.Save((Join-Path $Out $pg.file), $codec, $ep)
    $bmp.Dispose()
    $n++
}

foreach ($f in $fonts.Values) { $f.Dispose() }
Write-Output ("rendered {0} pages -> {1}" -f $n, $Out)

# 反测墨迹剖面：从**已落盘的 JPEG** 上量，而不是从排版清单推算 —— 这样回归测试
# 喂给检测器的数据，和浏览器里从画布上采的是同一类东西（含 JPEG 伪影）。
# 口径必须与 雨课堂助手.user.js 的 sampleProfile 一致：缩到 ProfileW 宽，逐行统计
# 「任一通道 < 235」的像素数与左右端点。24bpp 的字节序是 BGR，但判据对通道无序。
if ($Profiles -ne '') {
    $profPages = @()
    foreach ($pg in $pages) {
        $src = New-Object System.Drawing.Bitmap (Join-Path $Out $pg.file)
        $pw = $ProfileW
        $ph = [int][Math]::Round($src.Height * ($pw / $src.Width))
        $small = New-Object System.Drawing.Bitmap $pw, $ph
        $gg = [System.Drawing.Graphics]::FromImage($small)
        $gg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $gg.DrawImage($src, 0, 0, $pw, $ph)
        $gg.Dispose()
        $rect = New-Object System.Drawing.Rectangle 0, 0, $pw, $ph
        $data = $small.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
            [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $stride = [Math]::Abs($data.Stride)
        $buf = New-Object byte[] ($stride * $ph)
        [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $buf, 0, $buf.Length)
        $small.UnlockBits($data)
        $rows = New-Object System.Collections.ArrayList
        for ($y = 0; $y -lt $ph; $y++) {
            $cnt = 0; $mn = $pw; $mx = -1
            $base = $y * $stride
            for ($x = 0; $x -lt $pw; $x++) {
                $o = $base + $x * 3
                if ($buf[$o] -lt 235 -or $buf[$o + 1] -lt 235 -or $buf[$o + 2] -lt 235) {
                    $cnt++
                    if ($x -lt $mn) { $mn = $x }
                    if ($x -gt $mx) { $mx = $x }
                }
            }
            if ($cnt -gt 0) { [void]$rows.Add(@($y, $cnt, $mn, $mx)) }
        }
        $src.Dispose(); $small.Dispose()
        $profPages += [pscustomobject]@{ file = $pg.file; w = $pw; h = $ph; rows = $rows.ToArray() }
    }
    [System.IO.File]::WriteAllText($Profiles, (ConvertTo-Json -InputObject $profPages -Compress -Depth 5))
    Write-Output ("profiles {0} pages -> {1}" -f $profPages.Count, $Profiles)
}
