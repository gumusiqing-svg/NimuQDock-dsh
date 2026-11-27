Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
target = root & "\snowluma\start-snowluma.bat"
If Not fso.FileExists(target) Then
  MsgBox "找不到 " & target & vbCrLf & "请把 SnowLuma 的 pkg 目录放到 snowluma\pkg，并准备 snowluma\start-snowluma.bat", 48, "NimuQDock"
  WScript.Quit 1
End If
Set sh = CreateObject("WScript.Shell")
sh.Run "cmd /c """ & target & """", 0, False
