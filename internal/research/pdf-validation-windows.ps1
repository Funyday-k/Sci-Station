$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$fileType = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$pdfType = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-WinRT($operation, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}
try {
    $file = Wait-WinRT ($fileType::GetFileFromPathAsync([Console]::In.ReadToEnd())) $fileType
    $document = Wait-WinRT ($pdfType::LoadFromFileAsync($file)) $pdfType
    if ($document.PageCount -lt 1) { exit 2 }
    $page = $document.GetPage(0)
    $page.Dispose()
} catch { exit 2 }
