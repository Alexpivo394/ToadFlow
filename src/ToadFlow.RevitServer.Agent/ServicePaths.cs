using System.Security.AccessControl;
using System.Security.Principal;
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
}
