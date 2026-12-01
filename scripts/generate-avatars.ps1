# Regenerate the original local cartoon avatar pack (Windows / System.Drawing).
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root 'miniprogram/assets/avatars'
New-Item -ItemType Directory -Force $dest | Out-Null
function Color($hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }
function Oval($hex,$x,$y,$w,$h) {
  $brush = [System.Drawing.SolidBrush]::new((Color $hex))
  try { $script:g.FillEllipse($brush,[float]$x,[float]$y,[float]$w,[float]$h) } finally { $brush.Dispose() }
}
function Poly($hex,$coords) {
  $brush = [System.Drawing.SolidBrush]::new((Color $hex))
  $points = [System.Drawing.PointF[]]@(
    for($i=0;$i -lt $coords.Count;$i+=2){ [System.Drawing.PointF]::new([float]$coords[$i],[float]$coords[$i+1]) }
  )
  try { $script:g.FillPolygon($brush,$points) } finally { $brush.Dispose() }
}
function Line($hex,$x1,$y1,$x2,$y2,$width=3) {
  $pen=[System.Drawing.Pen]::new((Color $hex),[float]$width)
  $pen.StartCap=[System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap=[System.Drawing.Drawing2D.LineCap]::Round
  try {$script:g.DrawLine($pen,[float]$x1,[float]$y1,[float]$x2,[float]$y2)} finally {$pen.Dispose()}
}
function Face($skin,$border='#72566A') { Oval $border 27 44 106 98; Oval $skin 30 47 100 92 }
function Eyes($color='#493D51') {
  Oval $color 54 80 11 15; Oval $color 95 80 11 15
  Oval '#FFFFFF' 56 82 4 5; Oval '#FFFFFF' 97 82 4 5
  Oval '#F6B4B4' 43 104 17 9; Oval '#F6B4B4' 100 104 17 9
}
function Mouth($hex='#72566A') {
  Oval $hex 75 101 10 7
  $pen=[System.Drawing.Pen]::new((Color $hex),[float]2.6)
  try {$script:g.DrawArc($pen,[float]68,[float]105,[float]24,[float]14,[float]15,[float]150)} finally {$pen.Dispose()}
}
$palettes = @{
 bear='#FCE4D0';rabbit='#F7E6F3';cat='#FCE7C5';fox='#FDE0D4';panda='#DDEFE9';frog='#DFEFD3';lion='#FCE5B2';unicorn='#E6E2FF'
}
foreach($id in @('bear','rabbit','cat','fox','panda','frog','lion','unicorn')){
  $bmp=[System.Drawing.Bitmap]::new(160,160,[System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $script:g=[System.Drawing.Graphics]::FromImage($bmp)
  $script:g.Clear([System.Drawing.Color]::Transparent)
  $script:g.SmoothingMode=[System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  try {
    Oval $palettes[$id] 2 2 156 156
    Oval '#FFFFFF' 12 12 20 20
    switch($id){
      'bear' {
        Oval '#8F5C47' 22 31 44 44; Oval '#D69B74' 29 38 30 30
        Oval '#8F5C47' 94 31 44 44; Oval '#D69B74' 101 38 30 30
        Face '#CA936D' '#8F5C47'; Oval '#F4D3AD' 57 98 46 32; Eyes; Mouth
      }
      'rabbit' {
        Oval '#998296' 43 8 30 71; Oval '#FFF8F4' 46 11 24 65; Oval '#EAB8CB' 52 18 12 47
        Oval '#998296' 87 8 30 71; Oval '#FFF8F4' 90 11 24 65; Oval '#EAB8CB' 96 18 12 47
        Face '#FFF8F4' '#998296'; Eyes; Mouth '#B5799B'
      }
      'cat' {
        Poly '#A67850' @(32,69,29,27,68,49); Poly '#F4C987' @(35,61,34,34,61,51)
        Poly '#A67850' @(128,69,131,27,92,49); Poly '#F4C987' @(125,61,126,34,99,51)
        Poly '#E99D9A' @(39,49,39,39,54,50); Poly '#E99D9A' @(121,49,121,39,106,50)
        Face '#F8D694' '#A67850'; Eyes; Mouth
        Line '#B18568' 40 103 29 100 2; Line '#B18568' 40 111 29 114 2; Line '#B18568' 120 103 131 100 2; Line '#B18568' 120 111 131 114 2
      }
      'fox' {
        Poly '#A35D45' @(27,75,27,25,72,51); Poly '#EFA267' @(31,65,31,33,63,51)
        Poly '#A35D45' @(133,75,133,25,88,51); Poly '#EFA267' @(129,65,129,33,97,51)
        Face '#F39A59' '#A35D45'; Oval '#FFF4DF' 36 91 66 42; Oval '#FFF4DF' 58 91 66 42
        Eyes; Mouth '#805146'
      }
      'panda' {
        Oval '#4B5266' 24 31 38 40; Oval '#4B5266' 98 31 38 40
        Face '#FFFEFA' '#606274'; Oval '#51576C' 41 68 30 38; Oval '#51576C' 89 68 30 38
        Eyes '#302D41'; Mouth '#505468'
      }
      'frog' {
        Oval '#649A61' 33 33 43 49; Oval '#ADD69C' 37 37 35 43
        Oval '#649A61' 84 33 43 49; Oval '#ADD69C' 88 37 35 43
        Face '#B6DEA3' '#649A61'; Eyes '#354F4B'
        Line '#56855D' 65 111 95 111 3; Oval '#FAAAAA' 45 104 14 8; Oval '#FAAAAA' 101 104 14 8
      }
      'lion' {
        foreach($pos in @(@(35,32),@(61,20),@(88,27),@(108,49),@(106,81),@(86,113),@(48,112),@(22,82),@(19,52))){
          Oval '#B97945' $pos[0] $pos[1] 38 38
        }
        Oval '#B97945' 23 29 114 112
        Oval '#D59C53' 27 36 106 102
        Face '#F8D08A' '#B97945'; Oval '#FFF0CA' 59 100 42 29; Eyes; Mouth
      }
      'unicorn' {
        Poly '#A78BB7' @(29,76,32,28,63,52); Poly '#F8F1FF' @(34,64,36,36,56,53)
        Poly '#A78BB7' @(131,76,128,28,97,52); Poly '#F8F1FF' @(126,64,124,36,104,53)
        Face '#FCF2FF' '#A78BB7'
        Oval '#C6A3E9' 35 43 44 24; Oval '#F4AED0' 70 38 37 27; Oval '#A9DCE4' 101 45 26 31
        Poly '#CD9958' @(67,45,80,8,93,45); Poly '#FFE2A1' @(72,43,80,17,88,43)
        Line '#D4A970' 75 29 85 32 2
        Eyes '#635376'; Mouth '#AB86B8'
      }
    }
    $bmp.Save((Join-Path $dest ($id+'.png')),[System.Drawing.Imaging.ImageFormat]::Png)
  } finally {$script:g.Dispose();$bmp.Dispose()}
}
