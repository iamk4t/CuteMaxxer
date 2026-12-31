#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef Stage
  #error Pass /DStage=<folder with the packaged app>
#endif
#ifndef OutDir
  #define OutDir "."
#endif
#ifndef RepoRoot
  #define RepoRoot "..\.."
#endif
#ifndef IconFile
  #define IconFile RepoRoot + "\app\assets\icon.ico"
#endif

[Setup]
AppId={{C10785F4-6DC9-45B6-9B76-8EE554506F84}
AppName=CuteMaxxer
AppVersion={#AppVersion}
AppVerName=CuteMaxxer {#AppVersion}
AppPublisher=CuteMaxxer contributors
AppPublisherURL=https://github.com/iamk4t/CuteMaxxer
AppSupportURL=https://github.com/iamk4t/CuteMaxxer/issues
AppUpdatesURL=https://github.com/iamk4t/CuteMaxxer/releases
VersionInfoVersion={#AppVersion}
VersionInfoCompany=CuteMaxxer contributors
VersionInfoDescription=CuteMaxxer Setup
VersionInfoProductName=CuteMaxxer
VersionInfoProductVersion={#AppVersion}
DefaultDirName={autopf}\CuteMaxxer
DefaultGroupName=CuteMaxxer
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableDirPage=no
DisableReadyPage=no
LicenseFile={#RepoRoot}\LICENSE
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog commandline
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=classic
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\CuteMaxxer.exe
UninstallDisplayName=CuteMaxxer
OutputDir={#OutDir}
OutputBaseFilename=CuteMaxxer-Win64-Setup
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes
CloseApplications=yes
RestartApplications=no

[Messages]
LicenseAccepted=I &agree to the terms of the MIT License
LicenseNotAccepted=I &do not agree

[Tasks]
Name: "startmenu"; Description: "Create a &Start menu shortcut"; GroupDescription: "Shortcuts:"
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\CuteMaxxer"; Filename: "{app}\CuteMaxxer.exe"; IconFilename: "{app}\resources\app\assets\icon.ico"; Tasks: startmenu
Name: "{autodesktop}\CuteMaxxer"; Filename: "{app}\CuteMaxxer.exe"; IconFilename: "{app}\resources\app\assets\icon.ico"; Tasks: desktopicon

[Run]
Filename: "{win}\explorer.exe"; Parameters: """{app}\CuteMaxxer.exe"""; Description: "Launch CuteMaxxer"; Flags: nowait postinstall skipifsilent
Filename: "{win}\explorer.exe"; Parameters: """{app}\CuteMaxxer.exe"""; Flags: nowait; Check: IsUpdate

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\LocalMaxxer.exe')) then
    Result := 'This folder contains LocalMaxxer. Please choose a different folder for CuteMaxxer.';
end;

function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;
