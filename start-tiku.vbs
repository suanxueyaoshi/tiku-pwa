Option Explicit
Dim fso, sh, root
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = root
sh.Run "cmd /c start-tiku.cmd", 0, False
WScript.Sleep 3000
sh.Run "http://127.0.0.1:5177/", 1, False
