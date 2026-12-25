; SideDock installer: for the current Windows user, no administrator rights needed.
; Built by scripts/build.js, which passes VERSION, APPFILES and OUTFILE.
Unicode true
!include "MUI2.nsh"

Name "SideDock"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\SideDock"
RequestExecutionLevel user
SetCompressor zlib

!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SideDock"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define MUI_ICON "${__FILEDIR__}/../assets/icon.ico"
!define MUI_UNICON "${__FILEDIR__}/../assets/icon.ico"
!define MUI_WELCOMEPAGE_TITLE "Install SideDock ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "SideDock puts your web apps and Windows programs in one sidebar on the edge of your screen.$\r$\n$\r$\nIf SideDock is running, it will be closed during the install. Your apps and settings are kept."
!define MUI_FINISHPAGE_RUN "$INSTDIR\SideDock.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start SideDock now"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  nsExec::Exec 'taskkill /IM "SideDock.exe" /F'
  Pop $0
  Sleep 800
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "${APPFILES}"
  WriteUninstaller "$INSTDIR\Uninstall SideDock.exe"
  CreateShortcut "$SMPROGRAMS\SideDock.lnk" "$INSTDIR\SideDock.exe"
  CreateShortcut "$DESKTOP\SideDock.lnk" "$INSTDIR\SideDock.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "SideDock"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "SideDock"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\SideDock.exe,0"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall SideDock.exe"'
  WriteRegStr HKCU "${UNKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall SideDock.exe" /S'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM "SideDock.exe" /F'
  Pop $0
  Sleep 800
  ExecWait '"$INSTDIR\SideDock.exe" --remove-shortcuts'
  DeleteRegValue HKCU "${RUNKEY}" "SideDock"
  DeleteRegValue HKCU "${RUNKEY}" "electron.app.SideDock"
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$SMPROGRAMS\SideDock.lnk"
  Delete "$DESKTOP\SideDock.lnk"
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove your SideDock apps, groups and sign-ins?$\r$\n$\r$\nChoose No to keep them for a reinstall." /SD IDNO IDNO done
  RMDir /r "$APPDATA\SideDock"
  done:
SectionEnd
