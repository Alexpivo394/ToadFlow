using System.ComponentModel;
using System.Diagnostics;
using System.ServiceProcess;
using System.Text.RegularExpressions;

namespace ToadFlow.RevitServer.Agent.Servers;

/// <param name="Year">Год Revit Server; null — служба машины.</param>
public sealed record ServiceInfo(string Name, int? Year, bool Running);

public interface IServiceState
{
    List<ServiceInfo> Read(IEnumerable<int> years);
}

/// <summary>Службы, без которых Revit Server не работает. Отключённая администратором не сообщается: это решение, а не сбой.</summary>
public sealed partial class WindowsServiceState : IServiceState
{
    private static readonly TimeSpan CommandTimeout = TimeSpan.FromSeconds(10);

    public List<ServiceInfo> Read(IEnumerable<int> years)
    {
        var states = new List<ServiceInfo>();
        if (Service("W3SVC") is { } iis) states.Add(new ServiceInfo("IIS", null, iis));
        var pools = Pools();
        foreach (var year in years)
        {
            if (Service($"Revit Server AutoSync {year}") is { } sync) states.Add(new ServiceInfo("AutoSync", year, sync));
            if (pools.TryGetValue($"RevitServerAppPool{year}", out var running)) states.Add(new ServiceInfo("пул приложений", year, running));
        }

        return states;
    }

    /// <summary>Работает ли служба; null — её нет или она отключена.</summary>
    private static bool? Service(string name)
    {
        try
        {
            using var service = new ServiceController(name);
            return service.StartType == ServiceStartMode.Disabled ? null : service.Status is ServiceControllerStatus.Running or ServiceControllerStatus.StartPending;
        }
        catch (Exception exception) when (exception is InvalidOperationException or Win32Exception)
        {
            return null;
        }
    }

    private static Dictionary<string, bool> Pools()
    {
        var command = Path.Combine(Environment.SystemDirectory, "inetsrv", "appcmd.exe");
        if (!File.Exists(command)) return [];
        using var process = Process.Start(new ProcessStartInfo(command, "list apppool") { RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true });
        if (process is null) return [];
        var output = process.StandardOutput.ReadToEndAsync();
        if (output.Wait(CommandTimeout) && process.WaitForExit(CommandTimeout)) return ParsePools(output.Result);
        process.Kill();
        throw new System.TimeoutException("appcmd не ответил за 10 секунд");
    }

    internal static Dictionary<string, bool> ParsePools(string output) =>
        PoolLine().Matches(output).ToDictionary(m => m.Groups[1].Value, m => m.Groups[2].Value == "Started");

    [GeneratedRegex("""APPPOOL "([^"]+)" \(.*state:(\w+)\)""")]
    private static partial Regex PoolLine();
}
