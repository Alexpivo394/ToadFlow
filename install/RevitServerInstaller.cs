using WixSharp;
using File = WixSharp.File;

namespace Installer;

/// <summary>Установщик агента Revit Server: служба Windows под LocalSystem, подключение по SERVER и CODE, уборка данных при удалении.</summary>
public static class RevitServerInstaller
{
    private const string Exe = "ToadFlow.RevitServerAgent.exe";

    /// <summary>То же имя — в Program.cs службы.</summary>
    private const string ServiceName = "ToadFlowRevitServerAgent";

    public static int Build(string version, string folder)
    {
        var exeId = new Id("ServiceExe");
        var service = new ServiceInstaller
        {
            Name = ServiceName,
            DisplayName = "ToadFlow Revit Server Agent",
            Description = "Собирает нагрузку и работу Revit Server для «Аналитики» ToadFlow",
            DelayedAutoStart = true,
            // Не ждать запуска: не поднявшаяся служба не должна откатывать установку.
            StartOn = SvcEvent.Install,
            StopOn = SvcEvent.InstallUninstall_Wait,
            RemoveOn = SvcEvent.Uninstall_Wait,
            FirstFailureActionType = FailureActionType.restart,
            SecondFailureActionType = FailureActionType.restart,
            ThirdFailureActionType = FailureActionType.restart,
            RestartServiceDelayInSeconds = 60,
            ResetPeriodInDays = 1
        };

        var files = new Dir(new Id("INSTALLDIR"), @"%ProgramFiles%\ToadFlow\RevitServerAgent",
            new File(exeId, Path.Combine(folder, Exe)) { ServiceInstaller = service },
            new Files(Path.Combine(folder, "*.*"), path => !path.EndsWith(Exe, StringComparison.OrdinalIgnoreCase)));

        // Код одноразовый, поэтому подключение — до запуска службы: она сразу найдёт ключ. Отказ сервера установку не срывает.
        var register = new InstalledFileAction(exeId, "--register --server \"[SERVER]\" --code \"[CODE]\"", Return.ignore, When.Before, Step.StartServices,
            new Condition("SERVER AND CODE AND NOT REMOVE"))
        {
            Id = Window.RegisterAction, Execute = Execute.deferred, Impersonate = false, AttributesDefinition = "HideTarget=yes"
        };
        var cleanup = new InstalledFileAction(exeId, "--cleanup", Return.ignore, When.Before, Step.RemoveFiles,
            new Condition("REMOVE=\"ALL\" AND NOT UPGRADINGPRODUCTCODE"))
        {
            Id = Window.CleanupAction, Execute = Execute.deferred, Impersonate = false
        };

        var project = new Project("ToadFlow Revit Server Agent", files, register, cleanup)
        {
            GUID = new Guid("B0C6B0E4-3B2E-4B53-9C64-7A1F0D5E2C91"),
            Version = Version.Parse(version.Split('-')[0]),
            Platform = Platform.x64,
            Scope = InstallScope.perMachine,
            // Порядок тот же, что у агента фермы, и по той же причине: иначе обновление стирает файлы .NET, не изменившиеся между версиями.
            MajorUpgrade = new MajorUpgrade
            {
                Schedule = UpgradeSchedule.afterInstallExecute,
                DowngradeErrorMessage = "Уже установлена более новая версия [ProductName]."
            },
            UI = WUI.WixUI_ProgressOnly,
            OutDir = "output",
            OutFileName = $"ToadFlowRevitServerAgent-{version}",
            ControlPanelInfo =
            {
                Manufacturer = "ToadFlow",
                UrlInfoAbout = "https://github.com/Alexpivo394/ToadFlow",
                ProductIcon = @"src\ToadFlow.Agent\Resources\toadflow.ico"
            }
        };
        Window.Attach(project, "RevitServer", version);
        project.ResolveWildCards();
        return project.BuildMsi() is null ? 1 : 0;
    }
}
