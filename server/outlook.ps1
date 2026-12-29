param([int]$HoursAhead = 36)

# Reads upcoming appointments from the default Outlook calendar and prints
# them as JSON. Runs inside the signed-in user's session, so it sees whatever
# the desktop Outlook app sees. Only Subject, Start, End and Location are
# read, which keeps Outlook's object-model security prompt out of the way.

[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

$outlook = New-Object -ComObject Outlook.Application
$namespace = $outlook.GetNamespace('MAPI')
$calendar = $namespace.GetDefaultFolder(9)   # olFolderCalendar

$items = $calendar.Items
$items.IncludeRecurrences = $true
$items.Sort('[Start]')

$rangeStart = (Get-Date).Date
$rangeEnd = (Get-Date).AddHours($HoursAhead)
# Overlap test, which is the form Outlook needs when recurrences are expanded.
$filter = "[Start] <= '{0}' AND [End] >= '{1}'" -f $rangeEnd.ToString('g'), $rangeStart.ToString('g')
$found = $items.Restrict($filter)

$result = New-Object System.Collections.Generic.List[object]
foreach ($appt in $found) {
  if ($result.Count -ge 40) { break }
  $result.Add([pscustomobject]@{
    title    = [string]$appt.Subject
    start    = $appt.Start.ToString('o')
    end      = $appt.End.ToString('o')
    location = [string]$appt.Location
    allDay   = [bool]$appt.AllDayEvent
  })
}

ConvertTo-Json -InputObject @($result.ToArray()) -Compress
