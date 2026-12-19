' 一键启动（桌面快捷方式指向这里）：起 8787 接口 + 5177 页面，再自动开浏览器。
' 全程不显示任何窗口；真正的启动逻辑在 tools\launch-pwa.mjs，这里只负责把 node 叫起来。
Option Explicit
Dim sh, fso, root, nodeExe, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' 本文件在 <工程>\tools\ 下，工程根目录是上一层
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

' 优先用系统装的 Node；找不到就退回 PATH 里的 node
nodeExe = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"

If Not fso.FileExists(root & "\tools\launch-pwa.mjs") Then
  MsgBox "找不到 tools\launch-pwa.mjs，这个快捷方式可能指向了旧位置。" & vbCrLf & _
         "请把快捷方式重新建到： " & root, 48, "提库"
  WScript.Quit 1
End If

sh.CurrentDirectory = root
cmd = """" & nodeExe & """ """ & root & "\tools\launch-pwa.mjs"""
' 0 = 隐藏窗口, False = 不等待（launch-pwa 自己会等端口就绪再开浏览器）
sh.Run cmd, 0, False
