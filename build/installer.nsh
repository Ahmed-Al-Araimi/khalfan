; Khalfan's installer extras: Explorer's "Send to -> Khalfan" for the user who installs him (no admin).
; Pick files, right-click, Send to, Khalfan: he takes them as if you had dropped them on him.

!macro customInstall
  ; (a Send to entry of the same name that is already there, made by hand, is left alone)
  ${IfNot} ${FileExists} "$SENDTO\Khalfan.lnk"
  ${OrIf} ${isUpdated}
    CreateShortCut "$SENDTO\Khalfan.lnk" "$INSTDIR\Khalfan.exe" "" "$INSTDIR\Khalfan.exe" 0 SW_SHOWNORMAL "" "Hand these files to Khalfan"
  ${EndIf}
!macroend

!macro customUnInstall
  ; an update runs the old uninstaller first: keep the entry then, take it away only when he is really uninstalled
  ${ifNot} ${isUpdated}
    Delete "$SENDTO\Khalfan.lnk"
  ${endIf}
!macroend
