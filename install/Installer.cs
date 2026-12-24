using System.Text.RegularExpressions;
using Installer;
using WixSharp;
using File = WixSharp.File;

// Агент фермы: <версия> <папка опубликованного агента> <папки bin\Release.R20\publish … bin\Release.R27\publish>
// Агент Revit Server: revit-server <версия> <папка опубликованной службы>
if (args is ["revit-server", var serviceVersion, var serviceFolder]) return RevitServerInstaller.Build(serviceVersion, serviceFolder);
if (args.Length < 3)
{
    Console.Error.WriteLine("Использование: Installer <версия> <папка агента> <папки publish аддина…>");
    return 2;
}

var version = Version.Parse(args[0].Split('-')[0]);
var agentFolder = args[1];
const string agentExe = "ToadFlow.Agent.exe";

var agentExeId = new Id("AgentExe");
var agentFiles = new Dir(new Id("INSTALLDIR"), @"%ProgramFiles%\ToadFlow\Agent",
    new File(agentExeId, Path.Combine(agentFolder, agentExe)),
    new Files(Path.Combine(agentFolder, "*.*"), path => !path.EndsWith(agentExe, StringComparison.OrdinalIgnoreCase)));
var startMenu = new Dir(@"%ProgramMenu%\ToadFlow",
    new ExeFileShortcut("ToadFlow Agent", $"[INSTALLDIR]{agentExe}", "") { WorkingDirectory = "INSTALLDIR" });

// Аддин: манифест и папка для каждого года. До 2027 — общая папка аддинов в ProgramData, с 2027 — Program Files (как у Autodesk).
var addinDirs = new List<WixEntity>();
foreach (var publish in args[2..])
{
    var year = int.Parse(Regex.Match(Path.GetFullPath(publish), @"R(\d{2})[\\/]publish", RegexOptions.IgnoreCase).Groups[1].Value) + 2000;
    var root = year >= 2027 ? @"%ProgramFiles%\Autodesk\Revit\Addins" : @"%CommonAppDataFolder%\Autodesk\Revit\Addins";
    addinDirs.Add(new Dir($@"{root}\{year}", new Files(Path.Combine(publish, "*.*"))));
    Console.WriteLine($"Аддин для Revit {year}: {publish}");
}

// Регистрация после установки, если заданы SERVER и CODE: msiexec /i … SERVER=http://toadflow:8080 CODE=TF-XXXX-XXXX.
// Неверный код не валит установку: агент покажет окно подключения при первом запуске.
const string register = "--register --server \"[SERVER]\" --code \"[CODE]\"";
var registration = new InstalledFileAction(agentExeId, register, Return.ignore, When.After, Step.InstallFiles,
    new Condition("SERVER AND CODE AND NOT REMOVE"))
{
    Id = Window.RegisterAction,
    Execute = Execute.deferred,
    Impersonate = false,
    // Код подключения не пишется в журнал установки.
    AttributesDefinition = "HideTarget=yes"
};

// Обновление: работающий агент закрывается до проверки занятых файлов — по событию Global\ToadFlowAgentStop (агент 2.0 и новее
// выходит сам и закрывает свои Revit), а агент до 2.0, который события не слушает, — принудительно через 30 с. Скрипт передаётся в
// -EncodedCommand: в строке действия MSI квадратные скобки — ссылки на свойства.
const string stopScript = """
    try { $e = [System.Threading.EventWaitHandle]::OpenExisting('Global\ToadFlowAgentStop'); [void]$e.Set() } catch { }
    Get-Process -Name ToadFlow.Agent -ErrorAction SilentlyContinue | Wait-Process -Timeout 30 -ErrorAction SilentlyContinue
    Get-Process -Name ToadFlow.Agent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    """;
var encodedStop = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(stopScript));
var stopAgent = new WixQuietExecAction(@"[System64Folder]WindowsPowerShell\v1.0\powershell.exe",
    $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encodedStop}", Return.ignore, When.Before, Step.InstallValidate,
    Condition.Always)
{
    Id = Window.StopAction,
    Execute = Execute.immediate
};

// После установки — запуск агента в сессии того, кто ставит (немедленное действие идёт от его имени). Тихая установка от имени
// SYSTEM (средства развёртывания) агент не запускает: Revit в сессии службы работать не может, агент запустится при входе.
var startAgent = new InstalledFileAction(agentExeId, "--autostart", Return.asyncNoWait, When.After, Step.InstallFinalize,
    new Condition("NOT REMOVE AND LogonUser <> \"SYSTEM\""))
{
    Execute = Execute.immediate
};

var project = new Project("ToadFlow Agent", [agentFiles, startMenu, .. addinDirs, registration, stopAgent, startAgent])
{
    GUID = new Guid("5E1A4B2D-8C73-4F0A-9D61-3B7E2C9F4A18"),
    Version = version,
    Platform = Platform.x64,
    Scope = InstallScope.perMachine,
    // Новая версия ставится поверх прежней, и только потом прежняя удаляется. Если удалять прежнюю первой (по умолчанию), MSI ещё до
    // удаления решает не ставить файлы, которые лежат на диске той же версии (рантайм .NET), а удаление их стирает: агент 2.0.0 поверх
    // 1.7.1 не запускался без hostpolicy.dll. Порядок требует постоянных GUID компонентов — WixSharp выводит их из GUID и пути файла.
    MajorUpgrade = new MajorUpgrade
    {
        Schedule = UpgradeSchedule.afterInstallExecute,
        DowngradeErrorMessage = "Уже установлена более новая версия [ProductName]."
    },
    UI = WUI.WixUI_ProgressOnly,
    OutDir = "output",
    OutFileName = $"ToadFlowAgent-{args[0]}",
    // Значок в «Приложения» Windows; ярлык в «Пуске» берёт значок самого exe агента.
    ControlPanelInfo =
    {
        Manufacturer = "ToadFlow",
        UrlInfoAbout = "https://github.com/Alexpivo394/ToadFlow",
        ProductIcon = @"src\ToadFlow.Agent\Resources\toadflow.ico"
    },
    // Агент работает в сессии пользователя (Revit не запускается службой): автозапуск при входе любого пользователя.
    RegValues =
    [
        new RegValue(RegistryHive.LocalMachine, @"Software\Microsoft\Windows\CurrentVersion\Run", "ToadFlowAgent",
            $"\"[INSTALLDIR]{agentExe}\" --autostart") { Win64 = true }
    ]
};

Window.Attach(project, "Farm", args[0]);
project.ResolveWildCards();
var msi = project.BuildMsi();
return msi is null ? 1 : 0;
