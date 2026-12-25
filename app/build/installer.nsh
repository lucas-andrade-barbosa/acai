; Included by electron-builder in the installer and in the uninstaller.
;
; electron-builder finds out whether the app is open by starting hidden PowerShell windows, which is what antivirus programs
; watch installers for. This asks Windows directly, starts no other program, and still touches only what runs from the app's folder.

Var acaiFolder
Var acaiOpen
Var acaiTries

; Counts in $acaiOpen the programs that run from the installation folder; with END 1 it also closes them.
!macro acaiPrograms END
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $acaiOpen 0
  ; the folder with one backslash at its end, however it was given
  StrCpy $R1 "$INSTDIR" 1 -1
  ${If} $R1 == "\"
    StrCpy $acaiFolder "$INSTDIR"
  ${Else}
    StrCpy $acaiFolder "$INSTDIR\"
  ${EndIf}
  StrLen $R2 $acaiFolder
  System::Alloc 16384
  Pop $R3
  System::Call 'psapi::EnumProcesses(p R3, i 16384, *i .R4) i .R5'
  ; a whole drive is not the folder of a program: nothing in it may be closed
  ${If} $R5 = 0
  ${OrIf} $R2 < 4
    StrCpy $R4 0
  ${EndIf}
  IntOp $R4 $R4 / 4
  StrCpy $R6 0
  ${While} $R6 < $R4
    IntOp $R7 $R6 * 4
    IntOp $R7 $R3 + $R7
    System::Call '*$R7(i .R8)'
    IntOp $R6 $R6 + 1
    ; PROCESS_QUERY_LIMITED_INFORMATION
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i R8) p .R9'
    ${If} $R9 <> 0
      StrCpy $R1 ""
      System::Call 'kernel32::QueryFullProcessImageNameW(p R9, i 0, w .R1, *i ${NSIS_MAX_STRLEN}) i .R5'
      System::Call 'kernel32::CloseHandle(p R9)'
      StrCpy $R7 $R1 $R2
      System::Call 'kernel32::GetCurrentProcessId() i .R5'
      ${If} $R7 == $acaiFolder
      ${AndIf} $R8 <> $R5
      ${AndIf} $R1 != "$acaiFolder${UNINSTALL_FILENAME}"
        IntOp $acaiOpen $acaiOpen + 1
        !if ${END} == 1
          ; PROCESS_TERMINATE | SYNCHRONIZE
          System::Call 'kernel32::OpenProcess(i 0x100001, i 0, i R8) p .R9'
          ${If} $R9 <> 0
            System::Call 'kernel32::TerminateProcess(p R9, i 0)'
            System::Call 'kernel32::WaitForSingleObject(p R9, i 5000)'
            System::Call 'kernel32::CloseHandle(p R9)'
          ${EndIf}
        !endif
      ${EndIf}
    ${EndIf}
  ${EndWhile}
  System::Free $R3
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
!macroend

; Takes the place of electron-builder's own check.
!macro customCheckAppRunning
  !insertmacro acaiPrograms 0
  ${If} $acaiOpen > 0
    ${If} ${isUpdated}
      ; an update has just asked the app to quit
      Sleep 1300
    ${Else}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
    ${EndIf}
    StrCpy $acaiTries 0
    ${Do}
      !insertmacro acaiPrograms 1
      Sleep 500
      !insertmacro acaiPrograms 0
      ${If} $acaiOpen = 0
        ${ExitDo}
      ${EndIf}
      IntOp $acaiTries $acaiTries + 1
      ${If} $acaiTries > 2
        ; it may be running as administrator: the person has to close it
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
        Quit
        StrCpy $acaiTries 0
      ${EndIf}
    ${Loop}
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
; An update runs the uninstaller of the version it finds. Those made before this file start PowerShell, so ours is put in
; their place first. Where it cannot be written, which is so until the person allows changes for all users, theirs runs.
!macro acaiNewUninstaller FOLDER
  ${If} "${FOLDER}" != ""
  ${AndIf} ${FileExists} "${FOLDER}\${UNINSTALL_FILENAME}"
    File "/oname=${FOLDER}\${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
  ${EndIf}
!macroend

; An update keeps the shortcuts it finds: they are given the app's current id, or Windows shows its notices under no name.
!macro customInstall
  ${If} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}
  ${If} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  ClearErrors
!macroend

!macro customInit
  SetOverwrite try
  !insertmacro acaiNewUninstaller "$perMachineInstallationFolder"
  !insertmacro acaiNewUninstaller "$perUserInstallationFolder"
  SetOverwrite on
  ClearErrors
!macroend
!endif
