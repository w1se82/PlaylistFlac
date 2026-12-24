# PlaylistFlac - covers.ps1, ingeladen door PlaylistFlac.ps1 (dot-source).
# Puur ASCII houden: Windows PowerShell 5.1 leest bestanden zonder BOM als ANSI.

# --- coverart ---------------------------------------------------------------
#
# "Check coverart" in het analysescherm: app\analyse\covers.py kijkt per playlist welke
# tracks geen cover in het bestand hebben en zoekt er een bij Deezer (of iTunes). De
# voorstellen komen in data\covers\<playlist> (voorstel.json en 001.jpg, 002.jpg, ...).
#
# Pas als je daarna op "Covers toevoegen" klikt, zet covers.py ze in de bestanden: het
# enige wat PlaylistFlac ooit aan je muziek verandert, en alleen op jouw klik. Eerst
# gaat een kopie van elk bestand naar data\cover-backup\<datum>\<playlist>; na het
# schrijven controleert hij dat audio en tags gelijk zijn gebleven, anders zet hij de
# kopie terug. Traktor en rekordbox lezen alleen covers uit het bestand zelf.

$CoverScript = Join-Path (Join-Path $AppDir 'analyse') 'covers.py'
$CoverRoot   = Join-Path $DataDir 'covers'
$CoverBackup = Join-Path $DataDir 'cover-backup'

function Get-CoverDir($name) { return (Join-Path $CoverRoot (Safe-FileName $name)) }

# Naam van playlist $i zoals het analysescherm hem gebruikt, of '' als die er niet is.
function Get-CoverName([int]$i) {
    $pl = $cfg['playlists'][$i]
    if (-not $pl) { return '' }
    if ($pl.Name) { return $pl.Name }
    $info = try { Get-PlaylistInfo $i } catch { $null }
    if ($info) { return $info.Name } else { return '' }
}

# mutagen staat in de omgeving van de analyse; ontbreekt hij, dan alleen dat erbij
function Install-CoverPython {
    if (-not (Test-Path $AnaPy)) { throw (L 'Installeer eerst de analyse (Analyseren & exporteren).' 'Install the analysis first (Analyse & export).') }
    $r = Invoke-Logged $AnaPy @('-I', $CoverScript, '--check') { }
    if (-not $r.Code) { return }
    Add-TaskLog (L 'Eenmalig: mutagen installeren' 'Once: installing mutagen')
    $r = Invoke-Logged $AnaPy @('-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off', 'mutagen') { }
    if ($r.Code) { throw ((L 'Installeren mislukte' 'Installing failed') + ": $(Last-Lines $r.Err)") }
}

function Run-Covers($task) {
    [void](Load-Config)
    $name = Get-CoverName ([int]$task.index)
    if (-not $name) { $name = $task.name }
    if (-not $name -or $name -eq 'playlist') { throw (L 'Die playlist bestaat niet (meer).' 'That playlist no longer exists.') }
    Update-Task @{ name = $name; phase = 'covers' } -Force
    Install-CoverPython
    $dir = Get-CoverDir $name
    $st = @{ n = 0; met = 0; zonder = 0; gevonden = 0; ok = 0; fout = 0 }
    $onLine = {
        param($l)
        try { $m = $l | ConvertFrom-Json } catch { return }
        $naam = if ($m.naam) { [IO.Path]::GetFileNameWithoutExtension($m.naam) } else { '' }
        if ($m.t -eq 'start') {
            $st.n = [int]$m.n
            Update-Task @{ total = $st.n; done = 0; current = '' } -Force
        } elseif ($m.t -eq 'track') {
            if ($m.status -eq 'ok') { Add-TaskLog ((L 'Cover toegevoegd: {0}' 'Cover added: {0}') -f $naam) }
            elseif ($m.status -eq 'had al') { Add-TaskLog ((L 'Had intussen al een cover: {0}' 'Already had a cover by now: {0}') -f $naam) }
            elseif ($m.cover -eq $false) {
                if ($m.gevonden) { Add-TaskLog ((L 'Geen cover: {0} - voorstel: {1}' 'No cover: {0} - suggestion: {1}') -f $naam, $m.gevonden) }
                else { Add-TaskLog ((L 'Geen cover: {0} - niets gevonden' 'No cover: {0} - nothing found') -f $naam) }
            }
            Update-Task @{ done = [int]$m.i; current = $naam } -Force
        } elseif ($m.t -eq 'fout') {
            Add-TaskLog ((L 'Mislukt' 'Failed') + ": $naam - $($m.msg)")
            Update-Task @{ done = [int]$m.i } -Force
        } elseif ($m.t -eq 'klaar') {
            foreach ($k in 'met', 'zonder', 'gevonden', 'ok', 'fout') { if ($null -ne $m.$k) { $st[$k] = [int]$m.$k } }
        }
    }

    if ($task.mode -eq 'toevoegen') {
        $imgs = @($task.imgs | Where-Object { "$_" -match '^\d{3}\.jpg$' })
        if (-not $imgs.Count) { throw (L 'Kies minstens een cover.' 'Choose at least one cover.') }
        if (-not (Test-Path -LiteralPath (Join-Path $dir 'voorstel.json'))) { throw (L 'Doe eerst Check coverart.' 'Run Check cover art first.') }
        $backup = Join-Path (Join-Path $CoverBackup (Get-Date -Format 'yyyy-MM-dd')) (Safe-FileName $name)
        Add-TaskLog ((L '{0} covers in de bestanden zetten; eerst een kopie naar {1}' 'Putting {0} covers into the files; first a copy to {1}') -f $imgs.Count, $backup)
        $argList = @('-I', $CoverScript, '--voegtoe', '--map', $dir, '--backup', $backup, '--cache', (Join-Path $ExportDir 'analyse-cache.json'), '--img') + $imgs
        $r = Invoke-Logged $AnaPy $argList $onLine
        if ($r.Code) { throw ((L 'Covers toevoegen stopte met een fout' 'Adding covers stopped with an error') + ": $(Last-Lines $r.Err)") }
        $msg = (L '{0} covers toegevoegd in {1}. De originelen staan in {2}.' '{0} covers added in {1}. The originals are in {2}.') -f $st.ok, $name, $backup
        if ($st.fout) { $msg += ' ' + ((L 'Bij {0} mislukt; die bestanden zijn onveranderd.' 'Failed for {0}; those files are unchanged.') -f $st.fout) }
        Update-Task @{ state = 'klaar'; message = $msg; current = '' } -Force
        return
    }

    $files = @(Get-PlaylistFiles $name)
    if (-not $files.Count) { throw (L "Geen muziek gevonden in de map van $name." "No music found in the folder of $name.") }
    Add-TaskLog ((L '{0} tracks nakijken op coverart' 'Checking {0} tracks for cover art') -f $files.Count)
    New-Item -ItemType Directory -Force $dir | Out-Null
    $list = Join-Path $dir 'lijst.txt'
    [IO.File]::WriteAllLines($list, [string[]]$files, $Utf8)
    $r = Invoke-Logged $AnaPy @('-I', $CoverScript, '--zoek', '--lijst', $list, '--map', $dir) $onLine
    if ($r.Code) { throw ((L 'Check coverart stopte met een fout' 'Check cover art stopped with an error') + ": $(Last-Lines $r.Err)") }
    $msg = if (-not $st.zonder) { (L 'Alle {0} tracks hebben een cover.' 'All {0} tracks have a cover.') -f $st.n }
           else { (L '{0} van {1} tracks hebben geen cover; voor {2} een voorstel gevonden. Kijk ze na in Analyseren & exporteren en kies Covers toevoegen.' '{0} of {1} tracks have no cover; found a suggestion for {2}. Look them over in Analyse & export and choose Add covers.') -f $st.zonder, $st.n, $st.gevonden }
    Update-Task @{ state = 'klaar'; message = $msg; current = '' } -Force
}

# Voor het analysescherm: per playlist de tracks zonder cover uit de laatste check.
function Get-CoverOverzicht {
    [void](Load-Config)
    return @(for ($i = 0; $i -lt $cfg['playlists'].Count; $i++) {
        $name = Get-CoverName $i
        if (-not $name) { continue }
        $p = Join-Path (Get-CoverDir $name) 'voorstel.json'
        if (-not (Test-Path -LiteralPath $p)) { continue }
        try { $v = [IO.File]::ReadAllText($p, $Utf8) | ConvertFrom-Json } catch { continue }
        [ordered]@{
            index = $i; name = $name; datum = $v.datum; totaal = [int]$v.totaal; met = [int]$v.met
            tracks = @($v.tracks | ForEach-Object { [ordered]@{ naam = $_.naam; zoek = $_.zoek; bron = $_.bron; gevonden = $_.gevonden; img = $_.img } })
        }
    })
}

# Een voorstelplaatje; alleen 001.jpg-namen uit de map van een bestaande playlist.
function Get-CoverImage([int]$Index, [string]$File) {
    if ($File -notmatch '^\d{3}\.jpg$') { return $null }
    [void](Load-Config)
    $name = Get-CoverName $Index
    if (-not $name) { return $null }
    $p = Join-Path (Get-CoverDir $name) $File
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    return [IO.File]::ReadAllBytes($p)
}
