using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32;
using ToadFlow.Agent.Config;

namespace ToadFlow.RevitServer.Agent;

/// <summary>Папка службы: ключ, место в логах, очередь и свой журнал. Внутри — имена людей и моделей: читать её могут только система и администраторы.</summary>
internal static class ServicePaths
{
    public static string Root { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "ToadFlow", "RevitServerAgent");

    public static string Logs => Path.Combine(Root, "logs");

    public static AgentConfigFile Config { get; } = new(Root, "ToadFlow.RevitServerAgent.Key"u8.ToArray());

    /// <summary>Создать папку с закрытым доступом — до первой записи в неё.</summary>
    public static void Prepare()
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        foreach (var who in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(who, null), FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        var folder = new DirectoryInfo(Root);
        folder.Parent!.Create();
        if (folder.Exists) folder.SetAccessControl(security);
        else folder.Create(security);
    }

    /// <summary>По этому ключу окно установщика видит, что служба подключена: в её закрытую папку оно заглянуть не может. Секретов в нём нет.</summary>
    private const string Marker = Vendor + @"\RevitServerAgent";

    private const string Vendor = @"SOFTWARE\ToadFlow";

    public static void MarkConnected()
    {
        using var key = Registry.LocalMachine.CreateSubKey(Marker);
        key.SetValue("Connected", 1, RegistryValueKind.DWord);
    }

    /// <summary>Убрать всё, что служба оставила на машине. Установщик зовёт при удалении, когда служба уже остановлена.</summary>
    public static int Cleanup()
    {
        try
        {
            Registry.LocalMachine.DeleteSubKeyTree(Marker, throwOnMissingSubKey: false);
            // Общий раздел ToadFlow — только если в нём больше ничего нет.
            using (var parent = Registry.LocalMachine.OpenSubKey(Vendor))
                if (parent is { SubKeyCount: 0, ValueCount: 0 }) Registry.LocalMachine.DeleteSubKey(Vendor, throwOnMissingSubKey: false);
            if (Directory.Exists(Root)) Directory.Delete(Root, true);
            return 0;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            Console.WriteLine(exception.Message);
            return 3;
        }
    }
}
