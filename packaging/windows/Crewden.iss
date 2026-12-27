[Setup]
AppId=CrewdenWindowsBootstrap
AppName=Crewden 电脑端
AppVersion=1.0
AppPublisher=Crewden
DefaultDirName={localappdata}\Crewden
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
CreateAppDir=yes
CloseApplications=yes
CloseApplicationsFilter=*.exe
Uninstallable=yes
UninstallDisplayName=Crewden 电脑端
UninstallDisplayIcon={app}\Crewden.exe
DisableProgramGroupPage=yes
DisableDirPage=yes
UsePreviousLanguage=no
OutputDir=..\..\dist\windows-release
OutputBaseFilename=Crewden-Setup-x64
WizardStyle=modern
Compression=lzma2

[Files]
Source: "..\..\dist\windows-build\Crewden.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\windows-build\Crewden.exe.config"; DestDir: "{app}"; Flags: ignoreversion

[UninstallDelete]
Type: dirifempty; Name: "{app}"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  ExitCode: Integer;
begin
  if CurStep = ssPostInstall then begin
    if not Exec(ExpandConstant('{app}\Crewden.exe'),
      'install "' + ExpandConstant('{srcexe}') + '"', '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
      or (ExitCode <> 0) then RaiseException('未能安装 Crewden。请从原网页重新下载安装器。');
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ExitCode: Integer;
  AppExe: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  AppExe := ExpandConstant('{app}\Crewden.exe');
  if FileExists(AppExe) then begin
    if not Exec(AppExe, 'uninstall', '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
      or (ExitCode <> 0) then begin
      SuppressibleMsgBox('未能停止或清理 Crewden 后台服务。请等待更新结束后重试。', mbError, MB_OK, IDOK);
      Abort;
    end;
  end else begin
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Classes\crewden');
    DeleteFile(ExpandConstant('{userprograms}\Crewden.lnk'));
  end;
end;

[Messages]
FinishedLabelNoIcons=返回原网页，点击「连接这台电脑」。之后可从开始菜单打开 Crewden。
FinishedLabel=返回原网页，点击「连接这台电脑」。之后可从开始菜单打开 Crewden。
