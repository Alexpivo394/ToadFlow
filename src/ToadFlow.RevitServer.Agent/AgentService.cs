using System.Reflection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ToadFlow.RevitServer.Agent.Load;
using ToadFlow.RevitServer.Agent.Models;
using ToadFlow.RevitServer.Agent.Servers;

namespace ToadFlow.RevitServer.Agent;

/// <summary>Служба Windows. Без подключения к серверу ждёт: установщик может зарегистрировать её и позже.</summary>
internal sealed class AgentService(ILogger<AgentService> logger) : BackgroundService
{
    private static readonly TimeSpan RestTimeout = TimeSpan.FromMinutes(1);

    /// <summary>Пауза между запросами к REST Revit Server.</summary>
    private static readonly TimeSpan RestPause = TimeSpan.FromMilliseconds(500);

    public static string Version { get; } =
        typeof(AgentService).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("Агент Revit Server {Version} запущен", Version);
        var config = ServicePaths.Config.Load();
        if (config is null) logger.LogWarning("Агент не подключён к ToadFlow: запустите установщик с адресом сервера и кодом");
        while (config is null)
        {
            await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
            config = ServicePaths.Config.Load();
        }

        logger.LogInformation("Сервер ToadFlow: {Server}", config.ServerUrl);
        using var http = new HttpClient();
        // Прокси для localhost только мешает
        using var rest = new HttpClient(new SocketsHttpHandler { UseProxy = false }) { Timeout = RestTimeout };
        var environment = new AgentEnvironment(ServicePaths.Root, Environment.MachineName, Version, RevitServerDetector.ForMachine(), new WindowsLoadSource(), new WindowsServiceState(),
            http, new RestClient(rest, RestPause));
        await new AgentRuntime(config, environment, new Intervals(), TimeProvider.System, logger).RunAsync(stoppingToken);
    }
}
