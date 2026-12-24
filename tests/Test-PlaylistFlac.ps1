# Controles voor de ontwikkelaar. Draait met Windows PowerShell 5.1 en pwsh 7:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-PlaylistFlac.ps1
# Raakt je eigen data\ niet aan: alles gebeurt in een tijdelijke map.
# Met -ZonderServer slaat hij het starten van de webinterface over.

param([switch]$ZonderServer)

$ErrorActionPreference = 'Stop'
$Project = Split-Path $PSScriptRoot
$AppSrc = Join-Path $Project 'app'
$script:Fails = 0
$script:Count = 0

function Check($name, $got, $want) {
    $script:Count++
    if ("$got" -ceq "$want") { return }
    $script:Fails++
    Write-Host "FOUT  $name" -ForegroundColor Red
    Write-Host "      kreeg:    $got"
    Write-Host "      verwacht: $want"
}

# --- 1. alle scripts: geen syntaxfouten, puur ASCII ---------------------------

$scripts = @(Get-ChildItem (Join-Path $AppSrc 'PlaylistFlac.ps1')) + @(Get-ChildItem (Join-Path $AppSrc 'lib') -Filter '*.ps1') +
           @(Get-ChildItem $PSScriptRoot -Filter '*.ps1')
foreach ($f in $scripts) {
    $errs = $null
    [void][Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$errs)
    Check "syntax $($f.Name)" (@($errs).Count) 0
    $bytes = [IO.File]::ReadAllBytes($f.FullName)
    Check "ascii $($f.Name)" (@($bytes | Where-Object { $_ -gt 127 }).Count) 0
}

# Elk onderdeel in $LibParts bestaat, en elk bestand in app\lib staat in $LibParts.
$mainText = [IO.File]::ReadAllText((Join-Path $AppSrc 'PlaylistFlac.ps1'))
if ($mainText -notmatch '(?s)\$LibParts = (.+?)\r?\nforeach') { throw 'Geen $LibParts in PlaylistFlac.ps1' }
$parts = @([regex]::Matches($Matches[1], "'([a-z]+)'") | ForEach-Object { $_.Groups[1].Value })
$onDisk = @(Get-ChildItem (Join-Path $AppSrc 'lib') -Filter '*.ps1' | ForEach-Object { $_.BaseName }) | Sort-Object
Check 'LibParts = app\lib' (($parts | Sort-Object) -join ',') ($onDisk -join ',')

# --- 2. de onderdelen inladen met een tijdelijke data-map ----------------------

$Tmp = Join-Path ([IO.Path]::GetTempPath()) "pf-test-$PID"
New-Item -ItemType Directory -Force $Tmp | Out-Null
try {
    # dezelfde variabelen als bovenin PlaylistFlac.ps1, maar alles in $Tmp
    $OnWin = ($PSVersionTable.PSEdition -ne 'Core') -or [bool]$IsWindows
    $OnMac = [bool]$IsMacOS
    $AppDir = $AppSrc; $MainScript = Join-Path $AppSrc 'PlaylistFlac.ps1'; $LibDir = Join-Path $AppSrc 'lib'
    $Root = $Tmp; $UiDir = Join-Path $Project 'ui'
    $DataDir = Join-Path $Tmp 'data'; $StatusDir = Join-Path $DataDir 'status'; $BinDir = Join-Path $Tmp 'bin'
    $Exe = Join-Path $BinDir 'sockseek.exe'; $Ini = Join-Path $DataDir 'instellingen.ini'
    $IniExample = Join-Path $AppSrc 'instellingen.voorbeeld.ini'; $UiFile = Join-Path $Project 'index.html'
    $LogFile = Join-Path $StatusDir 'laatste-run.log'; $Utf8 = New-Object System.Text.UTF8Encoding($false)
    $Ports = 47821..47830; $Version = '0.0.0-test'; $UpdateRepo = 'x/y'
    $AnaScript = Join-Path $AppSrc 'analyse\analyse.py'; $AnaDir = Join-Path $DataDir 'analyse'
    $AnaPy = Join-Path $AnaDir 'venv\Scripts\python.exe'; $AnaReady = Join-Path $AnaDir 'klaar.txt'
    $ExportDir = Join-Path $DataDir 'export'
    function Say($text, $color = 'Gray') { }
    foreach ($part in $parts) { . (Join-Path $LibDir "$part.ps1") }

    # taal: L kiest, Resolve-Lang volgt instelling > browser
    $script:Lang = 'en'; Check 'L en' (L 'ja' 'yes') 'yes'
    $script:Lang = 'nl'; Check 'L nl' (L 'ja' 'yes') 'ja'
    $fakeReq = { param($al) [pscustomobject]@{ Headers = @{ 'Accept-Language' = $al } } }
    $script:cfg = @{ taal = 'auto' }
    Check 'Resolve-Lang browser nl' (Resolve-Lang (& $fakeReq 'nl-NL,nl;q=0.9,en;q=0.8')) 'nl'
    Check 'Resolve-Lang browser en' (Resolve-Lang (& $fakeReq 'en-GB,en;q=0.9')) 'en'
    $script:cfg = @{ taal = 'nl' }
    Check 'Resolve-Lang instelling' (Resolve-Lang (& $fakeReq 'en-US')) 'nl'
    $script:cfg = $null

    # elke t("...") in de interface heeft Engels in ui\lang-en.js
    $uiDir = Join-Path $Project 'ui'
    $langText = [IO.File]::ReadAllText((Join-Path $uiDir 'lang-en.js'))
    $enKeys = @{}
    foreach ($m in [regex]::Matches($langText, '(?m)^\s*"((?:[^"\\]|\\.)*)":')) { $enKeys[$m.Groups[1].Value] = $true }
    $missing = @()
    foreach ($f in 'app.js', 'rondleiding.js', 'demo.js') {
        $js = [IO.File]::ReadAllText((Join-Path $uiDir $f))
        foreach ($m in [regex]::Matches($js, '\b(?:t|tr)\("((?:[^"\\]|\\.)*)"')) {
            $k = $m.Groups[1].Value
            if ($k -match '[a-z]' -and -not $enKeys.ContainsKey($k)) { $missing += "$f`: $k" }
        }
        foreach ($m in [regex]::Matches($js, '(?:title|text): "((?:[^"\\]|\\.)*)"')) {
            if ($f -eq 'rondleiding.js' -and -not $enKeys.ContainsKey($m.Groups[1].Value)) { $missing += "$f`: $($m.Groups[1].Value)" }
        }
    }
    Check 'Engels voor elke t()' ($missing -join ' | ') ''

    # bestandsnamen van Soulseek, ook met tekens die [IO.Path] in PS 5.1 weigert
    Check 'RemoteStem quote' (Get-RemoteStem '@@user\Music\Artist - "Title" (Extended Mix).flac') 'Artist - "Title" (Extended Mix)'
    Check 'RemoteExt pipe' (Get-RemoteExt 'C:/a|b/Track | Edit.mp3') '.mp3'
    Check 'RemoteExt geen' (Get-RemoteExt 'folder/zonderpunt') ''
    Check 'RemoteName' (Get-RemoteName 'a\b/c.flac') 'c.flac'

    $s = Split-Title 'Fluppe - Original Mix'
    Check 'Split-Title base' $s.Base 'Fluppe'
    Check 'Split-Title versie' $s.Version 'Original Mix'
    $s = Split-Title 'Dont Mess (Extended Mix)'
    Check 'Split-Title haakjes' "$($s.Base)|$($s.Version)" 'Dont Mess|Extended Mix'

    Check 'FileVersion haakjes' (Get-FileVersion 'x\Kaufmann - Fluppe (Extended Mix) [www.dj-promo.org].flac' 'Fluppe') 'extended mix'

    Check 'Safe-FileName' (Safe-FileName 'AC/DC: "Live"? ') 'AC_DC_ _Live__'
    Check 'Quote-Arg simpel' (Quote-Arg 'abc') 'abc'
    Check 'Quote-Arg spatie' (Quote-Arg 'a b') '"a b"'

    Check 'versie nieuwer' (Compare-AppVersion '1.4.0' '1.3.5-beta') 1
    Check 'versie beta ouder' (Compare-AppVersion '1.4.0-beta' '1.4.0') -1
    Check 'versie gelijk' (Compare-AppVersion 'v1.3.5-beta' '1.3.5-beta') 0
    # updatekanaal: een gewone versie krijgt geen beta's, een beta krijgt alles
    $zip = { param($v) [pscustomobject]@{ name = "PlaylistFlac-$v.zip"; browser_download_url = "https://x/$v.zip" } }
    $rels = @(
        [pscustomobject]@{ tag_name = 'v2.1.0-beta'; prerelease = $true; draft = $false; assets = @(& $zip '2.1.0-beta') }
        [pscustomobject]@{ tag_name = 'v2.0.1'; prerelease = $false; draft = $false; assets = @(& $zip '2.0.1') }
        [pscustomobject]@{ tag_name = 'v2.0.0'; prerelease = $false; draft = $false; assets = @(& $zip '2.0.0') }
        [pscustomobject]@{ tag_name = 'v3.0.0'; prerelease = $false; draft = $true; assets = @(& $zip '3.0.0') })
    Check 'update gewoon -> gewoon' (Select-LatestRelease $rels '2.0.0').Version '2.0.1'
    Check 'update beta -> beta' (Select-LatestRelease $rels '1.7.2-beta').Version '2.1.0-beta'

    # rondleiding: onthouden, niet dubbel, rare namen weigeren, terugzetten
    Check 'rondleiding leeg' (@((Read-Rondleiding).seen).Count) 0
    [void](Update-Rondleiding ([pscustomobject]@{ seen = 'kies-versie' }))
    [void](Update-Rondleiding ([pscustomobject]@{ seen = 'kies-versie' }))
    [void](Update-Rondleiding ([pscustomobject]@{ seen = '../../etc' }))
    $r = Read-Rondleiding
    Check 'rondleiding een keer' (@($r.seen) -join ',') 'kies-versie'
    [void](Update-Rondleiding ([pscustomobject]@{ off = $true }))
    Check 'rondleiding uit' (Read-Rondleiding).off 'True'
    [void](Update-Rondleiding ([pscustomobject]@{ reset = $true }))
    $r = Read-Rondleiding
    Check 'rondleiding reset' "$(@($r.seen).Count) $($r.off)" '0 False'

    # dj-versies of het origineel
    $script:Prefs = @('extended', 'original', 'club')
    $mk = { param($u, $f, $len) [pscustomobject]@{ User = [pscustomobject]@{ Username = $u; HasFreeUploadSlot = $true; UploadSpeed = 9 }
        File = [pscustomobject]@{ Filename = "m\$f"; Length = $len; Size = 1; BitDepth = 16; SampleRate = 44100 } } }
    $pop = @{ Uri = 'p'; Artist = 'Zus'; Title = 'Lied'; Length = 200 }
    $res = @((& $mk 'a' 'Zus - Lied.flac' 330), (& $mk 'b' 'Zus - Lied.flac' 201), (& $mk 'c' 'Zus - Lied (Extended Mix).flac' 300),
             (& $mk 'd' 'Zus - Lied (Jan Remix).flac' 200), (& $mk 'e' 'Zus - Lied (Live).flac' 200), (& $mk 'g' 'Zus - Lied.flac' 330))
    $dj = @(Group-Versions $res $pop)
    Check 'aanrader dj' $dj[0].Label 'extended mix'
    # via JSON, zoals de bewaarde zoekresultaten
    $org = @(Sort-Original @(($dj | ConvertTo-Json -Depth 6 | ConvertFrom-Json) | ForEach-Object { $_ }) $pop)
    Check 'aanrader origineel' "[$($org[0].label)] $($org[0].length) $(@($org[0].candidates | ForEach-Object { $_.u }) -join ',')" '[] 201 b'
    Check 'origineel: extended voor remix en live' "$($org[1].label) $($org.Count)" 'extended mix 4'
    $rmx = @{ Uri = 'r'; Artist = 'Zus'; Title = 'Lied - Jan Remix'; Length = 200 }
    Check 'origineel: Spotify heeft de remix' (Sort-Original (Group-Versions $res $rmx) $rmx)[0].label 'jan remix'
    Set-PlaylistPref 'preftest' 'origineel'; $p1 = Get-PlaylistPref 'preftest'; Set-PlaylistPref 'preftest' 'dj'
    Check 'soort per playlist bewaard' "$p1 $(Get-PlaylistPref 'preftest')" 'origineel dj'

    # opnieuw kiezen en toch de oude houden (via het bestand, zoals in het echt)
    $chPath = Join-Path $StatusDir 'keuzetest.keuzes.json'
    $tr1 = @{ Uri = 'u1'; Artist = 'A'; Title = 'Een' }; $tr2 = @{ Uri = 'u2'; Artist = 'B'; Title = 'Twee' }
    Save-Choices @{ u1 = @{ status = 'binnen'; versie = 'Extended Mix'; bestand = 'A - Een.flac' } } $chPath
    $ch = Read-Choices $chPath
    foreach ($x in $tr1, $tr2, $tr1) { Set-Choice $ch $x 'terug' }     # twee keer terug: 'vorige' blijft
    Save-Choices $ch $chPath; $ch = Read-Choices $chPath
    Check 'opnieuw kiezen' "$($ch.u1.status) $($ch.u1.vorige.bestand) / $($ch.u2.status) $([bool]$ch.u2.vorige)" 'opnieuw A - Een.flac / opnieuw False'
    # tot de nieuwe binnen is staat de oude gewoon in de m3u8
    $chDir = Join-Path $Tmp 'keuzemap'; New-Item -ItemType Directory -Force $chDir | Out-Null
    foreach ($n in 'A - Een.flac', 'B - Twee.flac') { [IO.File]::WriteAllText((Join-Path $chDir $n), 'x') }
    [void](Write-PlaylistM3u @{ Key = 'keuzetest'; Name = 'k'; Tracks = @($tr2, $tr1) } $chDir)
    Check 'm3u8 bij opnieuw kiezen' ((@(Read-M3u (Join-Path $chDir 'k.m3u8')) | Split-Path -Leaf) -join ',') 'B - Twee.flac,A - Een.flac'
    # wat al op schijf staat niet opnieuw downloaden, een andere versie wel
    [IO.File]::WriteAllText((Join-Path $chDir 'B - Twee (Dub Mix).flac'), 'x')
    $fi = Get-FolderIndex $chDir
    $d1 = Get-DiskVersions $tr1 $ch.u1 $fi; $d2 = Get-DiskVersions $tr2 $ch.u2 $fi
    Check 'op schijf: label uit de keuze' (@($d1.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ';') 'extended mix=A - Een.flac'
    Check 'op schijf: label uit de naam' "$($d2.Count) $($d2['']) $($d2['dub mix'])" '2 B - Twee.flac B - Twee (Dub Mix).flac'
    $skipPath = Join-Path $StatusDir 'skiptest.keuzes.json'; Copy-Item $chPath $skipPath
    $pk = '[{"uri":"u1","label":"extended mix"},{"uri":"u1","label":"dub mix"},{"uri":"u2","label":""},{"uri":"u3","label":""}]' | ConvertFrom-Json
    $left = @(Skip-DiskPicks $pk @($tr1, $tr2) $chDir $skipPath)
    Check 'alleen nieuwe versies downloaden' (@($left | ForEach-Object { "$($_.uri):$($_.label)" }) -join ',') 'u1:dub mix,u3:'
    $sk = Read-Choices $skipPath
    Check 'op schijf telt als binnen' "$($sk.u1.status) $($sk.u1.versie) $($sk.u2.bestand)" 'binnen Extended Mix B - Twee.flac'
    [IO.File]::Delete((Join-Path $chDir 'A - Een.flac'))
    Check 'weggegooid telt niet als op schijf' (Get-DiskVersions $tr1 $ch.u1 (Get-FolderIndex $chDir)).Count 0
    foreach ($x in $tr1, $tr2) { Set-Choice $ch $x 'houden' }
    Save-Choices $ch $chPath; $ch = Read-Choices $chPath
    Check 'oude houden' "$($ch.u1.status) $($ch.u1.versie) $($ch.Count)" 'binnen Extended Mix 1'
    Set-Choice $ch $tr1 'houden'
    Check 'houden zonder opnieuw doet niets' $ch.u1.status 'binnen'

    # bijwerken: bestanden vervangen, data\ en app\bin weigeren
    $new = Join-Path $Tmp 'nieuw'; $work = Join-Path $Tmp 'werk'
    New-Item -ItemType Directory -Force (Join-Path $new 'app\lib'), $work | Out-Null
    [IO.File]::WriteAllText((Join-Path $new 'index.html'), 'nieuw')
    [IO.File]::WriteAllText((Join-Path $new 'app\lib\x.ps1'), '# x')
    [IO.File]::WriteAllText((Join-Path $Tmp 'index.html'), 'oud')
    Install-UpdateFiles $new $work
    Check 'update vervangt' ([IO.File]::ReadAllText((Join-Path $Tmp 'index.html'))) 'nieuw'
    Check 'update voegt toe' (Test-Path (Join-Path $Tmp 'app\lib\x.ps1')) 'True'
    New-Item -ItemType Directory -Force (Join-Path $new 'data') | Out-Null
    [IO.File]::WriteAllText((Join-Path $new 'data\instellingen.ini'), 'x')
    $refused = $false
    try { Install-UpdateFiles $new $work } catch { $refused = $true }
    Check 'update weigert data\' $refused 'True'
} finally {
    Remove-Item $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}

# --- 3. de webinterface starten vanuit een kopie ------------------------------

function Get-Url($url, $lang) {
    $req = [Net.WebRequest]::Create($url); $req.Timeout = 5000
    if ($lang) { $req.Headers['Accept-Language'] = $lang }
    try { $res = $req.GetResponse() } catch [Net.WebException] { $res = $_.Exception.Response; if (-not $res) { throw } }
    $sr = New-Object IO.StreamReader($res.GetResponseStream())
    $o = @{ Code = [int]$res.StatusCode; Type = $res.ContentType; Body = $sr.ReadToEnd() }
    $res.Close(); return $o
}
function Post-Json($url, $json, $lang) {
    $req = [Net.WebRequest]::Create($url); $req.Method = 'POST'; $req.ContentType = 'application/json'; $req.Timeout = 5000
    if ($lang) { $req.Headers['Accept-Language'] = $lang }
    $b = [Text.Encoding]::UTF8.GetBytes($json); $s = $req.GetRequestStream(); $s.Write($b, 0, $b.Length); $s.Close()
    try { $res = $req.GetResponse() } catch [Net.WebException] { $res = $_.Exception.Response; if (-not $res) { throw } }
    $sr = New-Object IO.StreamReader($res.GetResponseStream()); $t = $sr.ReadToEnd(); $res.Close(); return $t
}

$busy = $false
foreach ($p in 47821..47830) { try { [void](Get-Url "http://localhost:$p/ping.gif"); $busy = $true } catch { } }
if ($ZonderServer) {
    Write-Host 'Webinterface overgeslagen (-ZonderServer).' -ForegroundColor DarkGray
} elseif ($busy) {
    Write-Host 'Webinterface overgeslagen: PlaylistFlac draait al. Sluit hem en probeer opnieuw.' -ForegroundColor Yellow
} else {
    $stage = Join-Path ([IO.Path]::GetTempPath()) "pf-server-$PID"
    New-Item -ItemType Directory -Force (Join-Path $stage 'app\bin') | Out-Null
    Copy-Item (Join-Path $Project 'index.html') $stage
    Copy-Item (Join-Path $Project 'ui') (Join-Path $stage 'ui') -Recurse
    Copy-Item (Join-Path $AppSrc 'PlaylistFlac.ps1'), (Join-Path $AppSrc 'instellingen.voorbeeld.ini') (Join-Path $stage 'app')
    Copy-Item (Join-Path $AppSrc 'lib') (Join-Path $stage 'app\lib') -Recurse
    # een leeg sockseek-bestand, zodat hij niet 115 MB gaat downloaden
    # (sockseek.exe op Windows, sockseek op Mac en Linux)
    foreach ($n in 'sockseek.exe', 'sockseek') { [IO.File]::WriteAllText((Join-Path (Join-Path (Join-Path $stage 'app') 'bin') $n), '') }
    $ps = (Get-Process -Id $PID).Path
    $hidden = if ($IsLinux -or $IsMacOS) { @{} } else { @{ WindowStyle = 'Hidden' } }   # -WindowStyle bestaat alleen op Windows
    $proc = Start-Process $ps -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $stage 'app\PlaylistFlac.ps1'), '-Stil' -PassThru @hidden
    try {
        $base = $null
        for ($i = 0; $i -lt 40 -and -not $base; $i++) {
            Start-Sleep -Milliseconds 250
            foreach ($p in 47821..47830) { try { [void](Get-Url "http://localhost:$p/ping.gif"); $base = "http://localhost:$p" ; break } catch { } }
        }
        Check 'server start' ([bool]$base) 'True'
        if ($base) {
            $r = Get-Url "$base/"
            Check 'GET /' "$($r.Code) $($r.Body -match 'ui/app.js')" '200 True'
            foreach ($f in 'app.css', 'app.js', 'rondleiding.js', 'i18n.js', 'lang-en.js') {
                $r = Get-Url "$base/ui/$f"
                Check "GET /ui/$f" $r.Code 200
            }
            Check 'GET /ui/onbekend.js' (Get-Url "$base/ui/onbekend.js").Code 404
            Check 'GET /ui/../app/x' (Get-Url "$base/ui/..%2Fapp%2FPlaylistFlac.ps1").Code 404
            $st = (Get-Url "$base/api/state").Body | ConvertFrom-Json
            Check 'state niet ingesteld' $st.setup.ready 'False'
            Check 'state rondleiding' (@($st.rondleiding.seen).Count) 0
            $t = Post-Json "$base/api/rondleiding" '{"seen":"kies-versie"}' | ConvertFrom-Json
            Check 'POST rondleiding' (@($t.seen) -join ',') 'kies-versie'
            $st = (Get-Url "$base/api/state").Body | ConvertFrom-Json
            Check 'rondleiding bewaard' (@($st.rondleiding.seen) -join ',') 'kies-versie'
            # taal per verzoek: de browser zegt Engels of Nederlands
            Check 'state lang en' ((Get-Url "$base/api/state" 'en-US,en;q=0.9').Body | ConvertFrom-Json).lang 'en'
            Check 'state lang nl' ((Get-Url "$base/api/state" 'nl-NL,nl').Body | ConvertFrom-Json).lang 'nl'
            Check 'fout in het Engels' ((Post-Json "$base/api/playlists/add" '{"src":""}' 'en-US') | ConvertFrom-Json).error 'Paste a Spotify link first.'
            Check 'fout in het Nederlands' ((Post-Json "$base/api/playlists/add" '{"src":""}' 'nl') | ConvertFrom-Json).error 'Plak eerst een Spotify-link.'
            # de instelling wint van de browser
            [void](Post-Json "$base/api/settings" '{"taal":"nl"}' 'en-US')
            $st = (Get-Url "$base/api/state" 'en-US').Body | ConvertFrom-Json
            Check 'instelling taal' "$($st.lang) $($st.setup.taal)" 'nl nl'
            [void](Post-Json "$base/api/quit" '{}')
        }
        [void]$proc.WaitForExit(8000)
        Check 'server stopt' $proc.HasExited 'True'
        Check 'geen snelkoppeling-vlag (-Stil)' (Test-Path (Join-Path $stage 'data\status\snelkoppeling.txt')) 'False'
    } finally {
        if (-not $proc.HasExited) { $proc.Kill() }
        Start-Sleep -Milliseconds 300
        Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# --- de Python-analyse (alleen als die geinstalleerd is: numpy, librosa enz.) ---
$anaPy = @((Join-Path $Project 'data\analyse\venv\Scripts\python.exe'), (Join-Path $Project 'data/analyse/venv/bin/python')) |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($anaPy) {
    $env:PYTHONIOENCODING = 'utf-8'
    $out = @(& $anaPy -I -W ignore (Join-Path $PSScriptRoot 'test_analyse.py') 2>$null)
    $last = "$($out | Select-Object -Last 1)"
    Check 'analyse.py (tests\test_analyse.py)' ($last -match '^ok \d+$') $true
    if ($last -notmatch '^ok') { Write-Host "  $last" -ForegroundColor Red }
} else {
    Write-Host 'Python-analyse overgeslagen: niet geinstalleerd (data\analyse\venv).' -ForegroundColor Yellow
}

$color = if ($script:Fails) { 'Red' } else { 'Green' }
Write-Host ("{0} van {1} controles goed." -f ($script:Count - $script:Fails), $script:Count) -ForegroundColor $color
exit $script:Fails
