#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

[Setup]
AppId={{7D9E4A21-6C15-4D88-9E23-4B0F8819C790}
AppName=Crewden
AppVersion={#MyAppVersion}
AppPublisher=Crewden
CloseApplications=yes
CloseApplicationsFilter=*.exe
DefaultDirName={localappdata}\CrewdenDesktop\bin
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.17763
DisableProgramGroupPage=yes
DisableDirPage=auto
UsePreviousAppDir=yes
AppendDefaultDirName=no
AllowUNCPath=no
UsePreviousLanguage=no
ShowLanguageDialog=no
SetupIconFile=..\..\..\apps\desktop\icons\icon.ico
UninstallDisplayIcon={app}\CrewdenDesktop.exe
OutputDir=..\..\..\dist\desktop-windows-release
OutputBaseFilename=Crewden-Desktop-Setup-x64
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "..\..\..\dist\desktop-windows-build\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
Type: files; Name: "{app}\seed-archives\desktop-defaults.json"
Type: files; Name: "{code:DesktopHome}\desktop-defaults.json"
Type: files; Name: "{userprograms}\Crewden Desktop.lnk"
Type: files; Name: "{userdesktop}\Crewden Desktop.lnk"

[Files]
Source: "..\..\..\dist\desktop-windows-build\DesktopGatewayHost.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\dist\desktop-windows-build\DesktopGatewayHost.exe.config"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\dist\desktop-windows-build\CrewdenDesktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\apps\desktop\icons\128x128.png"; DestDir: "{app}"; DestName: "crewden-toast-icon.png"; Flags: ignoreversion
Source: "..\..\..\dist\desktop-windows-build\seed-archives\manifest.desktop-win32-x64.json"; DestDir: "{app}\seed-archives"; Flags: ignoreversion
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-win32-x64.json"; DestDir: "{app}\seed-archives"; Flags: ignoreversion
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-defaults.json"; DestDir: "{app}\seed-archives"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-defaults.json"; DestDir: "{code:DesktopHome}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-runtime-win32-x64.tar.gz"; DestDir: "{app}\seed-archives"; Flags: ignoreversion nocompression
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-app-win32-x64.tar.gz"; DestDir: "{app}\seed-archives"; Flags: ignoreversion nocompression
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-cua-driver-win32-x64.json"; DestDir: "{app}\seed-archives"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\..\..\dist\desktop-windows-build\seed-archives\desktop-cua-driver-win32-x64.zip"; DestDir: "{app}\seed-archives"; Flags: ignoreversion nocompression skipifsourcedoesntexist
Source: "..\..\..\dist\desktop-windows-build\MicrosoftEdgeWebView2Setup.exe"; Flags: dontcopy

[Icons]
Name: "{userprograms}\Crewden"; Filename: "{app}\CrewdenDesktop.exe"; WorkingDir: "{app}"; AppUserModelID: "work.crewden.desktop"; Comment: "{cm:DesktopDescription}"
Name: "{userdesktop}\Crewden"; Filename: "{app}\CrewdenDesktop.exe"; WorkingDir: "{app}"; AppUserModelID: "work.crewden.desktop"; Tasks: desktopicon; Comment: "{cm:DesktopDescription}"

[Registry]
Root: HKCU; Subkey: "Software\Crewden\Desktop"; ValueType: string; ValueName: "DataRoot"; ValueData: "{app}\data"; Check: CustomLayout; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\work.crewden.desktop"; ValueType: string; ValueName: "DisplayName"; ValueData: "Crewden"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\work.crewden.desktop"; ValueType: string; ValueName: "IconBackgroundColor"; ValueData: "0"
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\work.crewden.desktop"; ValueType: string; ValueName: "IconUri"; ValueData: "{app}\crewden-toast-icon.png"
Root: HKCU; Subkey: "Software\Classes\crewden-desktop"; ValueType: string; ValueName: ""; ValueData: "URL:Crewden"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\crewden-desktop"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\crewden-desktop\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\CrewdenDesktop.exe"",0"
Root: HKCU; Subkey: "Software\Classes\crewden-desktop\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\CrewdenDesktop.exe"" ""%1"""

; Start Desktop from the registered user shortcuts or the IM download page.
; Setup children inherit RedirectionGuard and cannot traverse the per-user runtime junctions.

[Code]
#include "WindowsHostArgs.generated.iss"

var
  PreviousDir: String;

procedure InitializeWizard;
begin
  RegQueryStringValue(HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7D9E4A21-6C15-4D88-9E23-4B0F8819C790}_is1',
    'InstallLocation', PreviousDir);
  PreviousDir := RemoveBackslashUnlessRoot(PreviousDir);
  WizardForm.SelectDirBrowseLabel.Caption := CustomMessage('StorageHint');
end;

function CustomLayout: Boolean;
begin
  { Old /DIR installs also use the original profile-based storage. }
  if IsUninstaller or (PreviousDir <> '') then
    Result := RegValueExists(HKCU, 'Software\Crewden\Desktop', 'DataRoot')
  else
    Result := CompareText(ExpandConstant('{app}'), ExpandConstant('{localappdata}\CrewdenDesktop\bin')) <> 0;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  SelectedDir: String;
  LongPathsEnabled: Cardinal;
begin
  Result := True;
  if (CurPageID = wpSelectDir) and (PreviousDir = '') then begin
    SelectedDir := RemoveBackslashUnlessRoot(WizardDirValue);
    if CompareText(SelectedDir, ExpandConstant('{localappdata}\CrewdenDesktop\bin')) <> 0 then begin
      if (not RegQueryDWordValue(HKLM, 'SYSTEM\CurrentControlSet\Control\FileSystem', 'LongPathsEnabled', LongPathsEnabled))
          or (LongPathsEnabled <> 1) then begin
        if Length(SelectedDir) > 80 then begin
          SuppressibleMsgBox(CustomMessage('PathTooLong'), mbError, MB_OK, IDOK);
          Result := False;
        end;
      end;
    end;
  end;
end;

function DesktopHome(Param: String): String;
begin
  Result := GetEnv('CREWDEN_DESKTOP_HOME');
  if Result <> '' then Exit;
  if CustomLayout then Result := ExpandConstant('{app}\data\desktop')
  else Result := ExpandConstant('{localappdata}\CrewdenDesktop');
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  ExitCode: Integer;
  RunKey, RunValue, AppExe, HostExe: String;
begin
  if Step <> usUninstall then Exit;
  AppExe := ExpandConstant('{app}\CrewdenDesktop.exe');
  HostExe := ExpandConstant('{app}\DesktopGatewayHost.exe');
  if FileExists(HostExe) then begin
    if not Exec(ExpandConstant('{app}\DesktopGatewayHost.exe'),
        UninstallHostArgs(AppExe, DesktopHome('')), '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
        or (ExitCode <> 0) then begin
      SuppressibleMsgBox(CustomMessage('StopFailed'), mbError, MB_OK, IDOK);
      Abort;
    end;
  end;
  RunKey := 'Software\Microsoft\Windows\CurrentVersion\Run';
  if RegQueryStringValue(HKCU, RunKey, 'CrewdenDesktop', RunValue) and
      (CompareText(RunValue, '"' + AppExe + '" --background') = 0) then begin
    if not RegDeleteValue(HKCU, RunKey, 'CrewdenDesktop') then begin
      SuppressibleMsgBox(CustomMessage('RemoveAutostartFailed'), mbError, MB_OK, IDOK);
      Abort;
    end;
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'CrewdenDesktop');
  end else if not RegValueExists(HKCU, RunKey, 'CrewdenDesktop') then
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'CrewdenDesktop');
end;

function IsWebView2Installed(): Boolean;
var
  Version: String;
begin
  Result :=
    (RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKLM64, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0'));
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  InstalledExe, SavedPreparingCaption: String;
  SavedPreparingVisible: Boolean;
  ExitCode: Integer;
begin
  Result := '';
  { Changing /DIR on maintenance would orphan shortcuts and node registrations. }
  if (PreviousDir <> '') and (CompareText(PreviousDir, ExpandConstant('{app}')) <> 0) then begin
    Result := CustomMessage('KeepLocation');
    Exit;
  end;
  { Install WebView2 before creating directories, stopping services, or writing files/registry/shortcuts. }
  if not IsWebView2Installed() then begin
    SavedPreparingCaption := WizardForm.PreparingLabel.Caption;
    SavedPreparingVisible := WizardForm.PreparingLabel.Visible;
    try
      WizardForm.PreparingLabel.Caption := CustomMessage('InstallingWebView2');
      WizardForm.PreparingLabel.Visible := True;
      WizardForm.Repaint();
      ExtractTemporaryFile('MicrosoftEdgeWebView2Setup.exe');
      ExitCode := -1;
      if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebView2Setup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then begin
        Result := FmtMessage(CustomMessage('WebView2Failed'), [IntToStr(ExitCode)]);
        Exit;
      end;
    finally
      WizardForm.PreparingLabel.Caption := SavedPreparingCaption;
      WizardForm.PreparingLabel.Visible := SavedPreparingVisible;
    end;
  end;
  if (PreviousDir = '') and CustomLayout then begin
    ExtractTemporaryFile('DesktopGatewayHost.exe');
    ExtractTemporaryFile('DesktopGatewayHost.exe.config');
    if not Exec(ExpandConstant('{tmp}\DesktopGatewayHost.exe'),
        PrepareInstallHostArgs(ExpandConstant('{app}')), '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then begin
      Result := CustomMessage('InvalidLocation');
      Exit;
    end;
    if ExitCode = 2 then begin
      Result := CustomMessage('PathTooLong');
      Exit;
    end;
    if ExitCode <> 0 then begin
      Result := CustomMessage('InvalidLocation');
      Exit;
    end;
  end;
  InstalledExe := ExpandConstant('{app}\CrewdenDesktop.exe');
  if FileExists(InstalledExe) then begin
    ExtractTemporaryFile('DesktopGatewayHost.exe');
    ExtractTemporaryFile('DesktopGatewayHost.exe.config');
    if not Exec(ExpandConstant('{tmp}\DesktopGatewayHost.exe'),
        PrepareOverwriteHostArgs(InstalledExe, DesktopHome('')), '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
        or (ExitCode <> 0) then begin
      Result := CustomMessage('StopFailed');
      Exit;
    end;
    // Seed preparation intentionally runs inside the newly launched CrewdenDesktop.exe
    // rather than here: Inno Setup children inherit Windows RedirectionGuard and cannot
    // traverse per-user runtime/workspace junctions (ERROR_UNTRUSTED_MOUNT_POINT / 448).
  end;
end;

[Messages]
en.CannotContinue=Follow the instructions above or click Cancel to exit.
zh.CannotContinue=请按上方提示操作，或点击“取消”退出。
en.FinishedLabelNoIcons=Crewden is installed. For a self-hosted IM, return to its download page and click “Connect to this IM after installation”. You can also open Crewden from the Start menu.
en.FinishedLabel=Crewden is installed. For a self-hosted IM, return to its download page and click “Connect to this IM after installation”. You can also open Crewden from the Start menu.
zh.FinishedLabelNoIcons=Crewden 已安装。使用自建 IM 时，请返回下载页，点击“安装后连接此 IM”。你也可以从开始菜单打开 Crewden。
zh.FinishedLabel=Crewden 已安装。使用自建 IM 时，请返回下载页，点击“安装后连接此 IM”。你也可以从开始菜单打开 Crewden。

[CustomMessages]
en.DesktopDescription=Crewden workspace and local assistants
zh.DesktopDescription=Crewden 工作台与本机助手管理
en.InstallingWebView2=Downloading and installing the Microsoft Edge WebView2 Runtime…
zh.InstallingWebView2=正在下载并安装 Microsoft Edge WebView2 运行环境…
en.WebView2Failed=Microsoft Edge WebView2 Runtime installation failed (error %1). Check your Internet connection, or install the Microsoft Edge WebView2 Evergreen Standalone Installer and run Setup again.
zh.WebView2Failed=Microsoft Edge WebView2 运行环境安装失败（错误码 %1）。请检查网络连接，或先手动下载安装 Microsoft Edge WebView2 独立安装包后重试。
en.StopFailed=Could not stop the desktop service. Wait for any update to finish and try again.
zh.StopFailed=未能停止桌面后台服务。请等待电脑端更新结束后重试。
en.RemoveAutostartFailed=Could not remove Crewden from startup apps.
zh.RemoveAutostartFailed=未能移除 Crewden 登录启动项。

en.StorageHint=Use a new NTFS folder for the runtime and new data. Existing nodes stay put.
zh.StorageHint=选择本机 NTFS 新目录（如 D:\Crewden）。运行环境和新数据也存到这里，已有节点不动。
en.InvalidLocation=Go back and choose a new, writable folder on a local NTFS drive.
zh.InvalidLocation=无法使用这个位置。请点击“上一步”返回目录选择页，输入可写的本机 NTFS 新目录，例如 D:\Crewden。
en.PathTooLong=The selected folder path is too long for Windows (use 80 characters or fewer when Windows Long Paths are disabled). Choose a shorter folder, such as D:\Crewden.
zh.PathTooLong=所选安装路径过长（未开启 Windows 长路径支持时需在 80 字符以内）。请选择更短的目录，例如 D:\Crewden。
en.KeepLocation=Updates must use the current installation folder. Run Setup again without changing the path.
zh.KeepLocation=升级需保留原安装目录。请重新运行安装包，不要更改路径。
