; FishFlow NSIS hooks — register `fishflow://` protocol for the current user on install,
; and clean up on uninstall only when it still points to this installation.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\fishflow" "" "URL:FishFlow Protocol"
  WriteRegStr HKCU "Software\Classes\fishflow" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\fishflow\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $0 HKCU "Software\Classes\fishflow\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"' 0 +2
    DeleteRegKey HKCU "Software\Classes\fishflow"
!macroend
