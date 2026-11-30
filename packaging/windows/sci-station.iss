; Per-user Sci-Station installer for Windows 11 x64.
; The supported client is Windows 11 x64. A windows-2025 build machine is Windows Server
; and is not a Windows 11 client test. The executable uses Evergreen WebView2.

#ifndef SourceDir
  #define SourceDir "."
#endif
#ifndef OutputDir
  #define OutputDir "."
#endif
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "Sci-Station-setup"
#endif

[Setup]
AppId={{7C1A9E2B-4F6D-4A11-9C3E-2B8D5F0A6E41}
AppName=Sci-Station
AppVersion={#MyAppVersion}
AppPublisher=Sci-Station
DefaultDirName={localappdata}\Programs\Sci-Station
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\Sci-Station.exe
MinVersion=10.0.22000
SetupMutex=SciStationSetup

[Files]
Source: "{#SourceDir}\Sci-Station.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\THIRD-PARTY-NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Sci-Station"; Filename: "{app}\Sci-Station.exe"

[Run]
Filename: "{app}\Sci-Station.exe"; Description: "Launch Sci-Station"; Flags: nowait postinstall skipifsilent
