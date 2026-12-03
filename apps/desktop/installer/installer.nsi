; DataCraft Studio installer (ADR-035).
;
; A per-user installer: no administrator rights, installs to
; %LOCALAPPDATA%\Programs\DataCraft Studio, and puts "DataCraft Studio"
; shortcuts on the desktop and in the Start menu (replacing same-named ones,
; such as those of the retired PowerShell launcher). It never touches the app's data: the
; Docker volume, the project folder and %LOCALAPPDATA%\DataCraftStudio (with
; the storage folder of ADR-036) stay as they are, also when uninstalling.
;
; Built by scripts/make-installer.mjs from electron-builder's unpacked app:
;   makensis -DVERSION=1.1.0 -DSOURCE_DIR=... -DOUT_FILE=... -DICON=... installer.nsi
;
; The app runs it for an update (T55, ADR-039) with "--updated --force-run"
; right as it closes: it then waits for the app's files to be free, shows only
; its progress, skips the finish page and opens the new version.

Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define APP_NAME "DataCraft Studio"
!define APP_EXE "DataCraft Studio.exe"
!define UNINSTALLER "Uninstall DataCraft Studio.exe"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\studio.datacraft.desktop"

Name "${APP_NAME}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
BrandingText "${APP_NAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1042 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1042 "FileDescription" "${APP_NAME} 설치"
VIAddVersionKey /LANG=1042 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "LegalCopyright" "${APP_NAME}"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "${APP_NAME} 열기"

Var Updated
Var ForceRun

!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipFinishWhenUpdating
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"

; The app's files cannot be replaced while its window is open. Ask to close it
; rather than ending it here: ending it would skip its own shutdown. The app's
; Python runtime (ADR-036) is checked too: it ends shortly after the window.
!macro WaitUntilClosed
  !insertmacro WaitUntilFree "$INSTDIR\${APP_EXE}"
  !insertmacro WaitUntilFree "$INSTDIR\resources\backend\python\python.exe"
!macroend

!macro WaitUntilFree FILE
  StrCpy $1 0
  ${Do}
    ClearErrors
    ${If} ${FileExists} "${FILE}"
      FileOpen $0 "${FILE}" a
      ${IfNot} ${Errors}
        FileClose $0
        ${Break}
      ${EndIf}
      ; An update starts while the app is still finishing its shutdown: wait
      ; up to 60 seconds before asking.
      ${If} $Updated == 1
      ${AndIf} $1 < 120
        IntOp $1 $1 + 1
        Sleep 500
        ${Continue}
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${APP_NAME}가 열려 있습니다. 창을 닫고 정리가 끝난 뒤 '다시 시도'를 누르세요." /SD IDCANCEL IDRETRY +2
      Abort
    ${Else}
      ${Break}
    ${EndIf}
  ${Loop}
!macroend

Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    StrCpy $Updated 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R1
  ${IfNot} ${Errors}
    StrCpy $ForceRun 1
  ${EndIf}
FunctionEnd

Function SkipFinishWhenUpdating
  ${If} $Updated == 1
    Abort
  ${EndIf}
FunctionEnd

Function .onInstSuccess
  ${If} $ForceRun == 1
    Exec '"$INSTDIR\${APP_EXE}"'
  ${EndIf}
FunctionEnd

Section "Install"
  ${If} $Updated == 1
    SetAutoClose true
  ${EndIf}
  !insertmacro WaitUntilClosed
  ; A clean copy: files of an older version must not linger next to the new ones.
  RMDir /r "$INSTDIR"
  SetOutPath "$INSTDIR"
  File /r "${SOURCE_DIR}\*.*"
  WriteUninstaller "$INSTDIR\${UNINSTALLER}"

  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\${UNINSTALLER}"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro WaitUntilClosed
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
