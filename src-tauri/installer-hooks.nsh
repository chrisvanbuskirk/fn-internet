; What Tauri's installer for Windows does about the background server, a task that runs this app's own program
; (src/service_windows.rs). Each command is the installed program's own, opens no window, and does nothing when it's off.

!macro NSIS_HOOK_PREUNINSTALL
  ; An installer that takes the last version away before it puts in its own runs this from the app's folder, and then the
  ; task stays for the new version. Anyone else runs a copy of it, from a temporary folder.
  ${If} $UpdateMode = 1
  ${OrIf} $EXEDIR == $INSTDIR
    nsExec::Exec /TIMEOUT=40000 '"$INSTDIR\${MAINBINARYNAME}.exe" --background-server stop'
  ${Else}
    nsExec::Exec /TIMEOUT=40000 '"$INSTDIR\${MAINBINARYNAME}.exe" --background-server off'
  ${EndIf}
  Pop $0
!macroend

; Whoever had it on has it running again, whether or not they open the app.
!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec /TIMEOUT=40000 '"$INSTDIR\${MAINBINARYNAME}.exe" --background-server start'
  Pop $0
!macroend
