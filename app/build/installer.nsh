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
      ; an update that the app itself started: the app is quitting, and gets up to ten seconds to save what it has to
      StrCpy $acaiTries 0
      ${Do}
        Sleep 500
        !insertmacro acaiPrograms 0
        IntOp $acaiTries $acaiTries + 1
        ${If} $acaiOpen = 0
        ${OrIf} $acaiTries >= 20
          ${ExitDo}
        ${EndIf}
      ${Loop}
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
  ; The installation section comes through here, after the last use of copyFile that matters. It has to be done from a macro that
  ; was defined before copyFile: taking one away from inside a later one breaks the later one.
  !ifmacrodef copyFile
    !include "${BUILD_RESOURCES_DIR}\no-copy.nsh"
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
; electron-builder replaces a version by copying its uninstaller to a temporary folder and running it there. A program without a
; signature that appears, runs and deletes others is what antivirus programs stop, so the installer does that work itself.
;
; acaiFind runs just before electron-builder's own section. It takes note of the version it finds, closes it, and hides its
; uninstaller from that section. customUnInstallCheck then takes the files away, at the point where the uninstaller would have run.
Var acaiOld
Var acaiOldEntry
Var acaiKeep

; Moves what is in a folder to another. $R0 is 1 if something in it was in use.
!macro acaiMove FROM TO
  StrCpy $R0 0
  FindFirst $R1 $R2 "${FROM}\*.*"
  ${While} $R2 != ""
    ${If} $R2 != "."
    ${AndIf} $R2 != ".."
    ${AndIf} $R2 != "previous-version"
      ClearErrors
      Rename "${FROM}\$R2" "${TO}\$R2"
      ${If} ${Errors}
        StrCpy $R0 1
        ${ExitWhile}
      ${EndIf}
    ${EndIf}
    FindNext $R1 $R2
  ${EndWhile}
  FindClose $R1
!macroend

; An update that the app started has nothing to ask: it goes where the app is, shows how far it is, and opens the app again.
; electron-builder already leaves out the choice of the folder. The other two pages are left out here.
!macro customInstallMode
  ${If} ${isUpdated}
    ${If} $hasPerUserInstallation == "1"
    ${AndIf} $hasPerMachineInstallation == "0"
      StrCpy $isForceCurrentInstall "1"
    ${ElseIf} $hasPerUserInstallation == "0"
    ${AndIf} $hasPerMachineInstallation == "1"
      StrCpy $isForceMachineInstall "1"
    ${EndIf}
  ${EndIf}
!macroend

!macro customFinishPage
  Function StartApp
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ; as the person, also when the installer runs as administrator
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  Function acaiSkipFinish
    ${If} ${isUpdated}
      HideWindow
      Call StartApp
      SetErrorLevel 0
      Quit
    ${EndIf}
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE acaiSkipFinish
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customHeader
  Section "-acaiFind"
    StrCpy $acaiOld ""
    ; for all users and silent, the next section starts the installer again as administrator: the work is left for that one
    ${If} $hasPerMachineInstallation == "1"
    ${AndIf} ${Silent}
      ${IfNot} ${UAC_IsAdmin}
        Goto acaiFound
      ${EndIf}
      !insertmacro setInstallModePerAllUsers
    ${EndIf}

    ; Someone who had the app for themselves and now installs it for all users has two places to clear, and there the earlier
    ; uninstaller still runs. Those of the first versions start PowerShell, so ours is put in their place first.
    ${If} $installMode == "all"
      ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $R1 != ""
      ${AndIf} ${FileExists} "$R1\${UNINSTALL_FILENAME}"
        SetOverwrite try
        File "/oname=$R1\${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
        SetOverwrite on
      ${EndIf}
    ${EndIf}

    ReadRegStr $acaiOldEntry SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ReadRegStr $acaiOld SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ; only a folder that holds the app and its uninstaller, and never a whole drive
    StrLen $R1 $acaiOld
    ${If} $acaiOldEntry == ""
    ${OrIf} $R1 < 4
    ${OrIfNot} ${FileExists} "$acaiOld\${APP_EXECUTABLE_FILENAME}"
    ${OrIfNot} ${FileExists} "$acaiOld\${UNINSTALL_FILENAME}"
      StrCpy $acaiOld ""
    ${Else}
      ; it may be in another folder than the one chosen now. This leaves the installer if the person does not want the app closed
      Push $INSTDIR
      StrCpy $INSTDIR $acaiOld
      !insertmacro customCheckAppRunning
      Pop $INSTDIR
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ${EndIf}
    acaiFound:
    ClearErrors
  SectionEnd
!macroend

; Takes the place of the check of how the uninstaller ended. It is the body of a function.
!macro customUnInstallCheck
  ${If} $acaiOld == ""
    ; the uninstaller ran, if there was one: the same as electron-builder does
    ${If} ${Errors}
      Return
    ${EndIf}
    ${If} $R0 != 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    Return
  ${EndIf}

  ; the same rule that electron-builder follows for the shortcuts it is about to make
  StrCpy $acaiKeep "false"
  ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" KeepShortcuts
  ${If} $isTryToKeepShortcuts == "true"
  ${AndIf} $R1 == "true"
  ${AndIf} ${FileExists} "$appExe"
    StrCpy $acaiKeep "true"
  ${EndIf}

  SetOutPath $TEMP
  ; what an update that was interrupted may have left
  RMDir /r "$acaiOld\previous-version"
  StrCpy $acaiTries 0
  ${Do}
    ; moved first and deleted after: a file in use puts everything back, and never leaves half of a version behind
    CreateDirectory "$acaiOld\previous-version"
    !insertmacro acaiMove "$acaiOld" "$acaiOld\previous-version"
    ${If} $R0 = 0
      ${ExitDo}
    ${EndIf}
    !insertmacro acaiMove "$acaiOld\previous-version" "$acaiOld"
    RMDir "$acaiOld\previous-version"
    Sleep 1000
    IntOp $acaiTries $acaiTries + 1
    ${If} $acaiTries > 5
      StrCpy $acaiTries 0
      ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY`
        WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString "$acaiOldEntry"
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  ${Loop}
  RMDir /r "$acaiOld\previous-version"
  RMDir "$acaiOld"

  ; without this, a version with another name would leave its shortcuts beside the new ones
  ${If} $acaiKeep == "false"
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
    WinShell::UninstShortcut "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
  ${EndIf}
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
  ClearErrors
!macroend

!macro customInstall
  ; an antivirus program may still have been reading these, or an earlier update may have been interrupted
  RMDir /r "$INSTDIR\previous-version"
  ${If} $acaiOld != ""
    RMDir /r "$acaiOld\previous-version"
    RMDir "$acaiOld"
  ${EndIf}

  ; the copy of the installer that earlier versions left with the person
  !ifdef APP_INSTALLER_STORE_FILE
    SetShellVarContext current
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $R1
    RMDir "$R1"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  !endif

  ; An update keeps the shortcuts it finds: they are given the app's current id, or Windows shows its notices under no name.
  ${If} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}
  ${If} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  ClearErrors
!macroend
!endif
