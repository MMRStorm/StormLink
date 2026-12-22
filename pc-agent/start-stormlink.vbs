Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronBin = scriptDir & "\node_modules\electron\dist\electron.exe"
If fso.FileExists(electronBin) Then
    WshShell.CurrentDirectory = scriptDir
    WshShell.Run """" & electronBin & """ .", 1, False
Else
    WshShell.CurrentDirectory = scriptDir
    WshShell.Run "cmd /c npm start", 1, False
End If
