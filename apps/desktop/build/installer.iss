; ClipForge Studio — Script de Instalador Oficial Windows (Inno Setup 6 + Auto-Updater silencioso)
#ifndef MyAppVersion
  #define MyAppVersion "0.5.0"
#endif
#define MyAppName "ClipForge Studio"
#define MyAppPublisher "ClipForge Studio"
#define MyAppExeName "ClipForge Studio.exe"

[Setup]
AppId={{8F54D7E2-4B61-4E2A-9D2B-71C8F0A53C19}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=force
RestartApplications=no
OutputDir=..\release
OutputBaseFilename=ClipForge-Studio-Setup-{#MyAppVersion}
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\resources\icon.ico
WizardStyle=modern
WizardImageFile=wizard-large.bmp
WizardSmallImageFile=wizard-small.bmp
Compression=lzma2/fast
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\release\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\resources\icon.ico"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\resources\icon.ico"; Tasks: desktopicon

[Run]
; Instalación interactiva normal por el usuario
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
; Auto-relanzamiento tras pulsar «Reiniciar y actualizar» (/VERYSILENT /AUTORELAUNCH=1)
Filename: "{app}\{#MyAppExeName}"; Flags: nowait skipifnotsilent; Check: ShouldAutoRelaunch

[Code]
function ShouldAutoRelaunch(): Boolean;
begin
  Result := ExpandConstant('{param:AUTORELAUNCH|0}') = '1';
end;
