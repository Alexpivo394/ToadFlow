using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ToadFlow.Agent.Config;
using ToadFlow.Agent.Logging;

[assembly: SupportedOSPlatform("windows")]

namespace ToadFlow.RevitServer.Agent;

/// <summary>
///     Без аргументов — служба. <c>--register --server http://toadflow:8080 --code RS-XXXX-XXXX</c> — подключение, его зовёт установщик:
///     код 0 — успех, 1 — сервер отказал, 2 — неверные аргументы, 3 — нет прав администратора. <c>--cleanup</c> — удалить данные службы (при её удалении).
/// </summary>
internal static class Program
{
    /// <summary>То же имя — в установщике.</summary>
    public const string ServiceName = "ToadFlowRevitServerAgent";

    private static async Task<int> Main(string[] args)
    {
        if (args.Length > 0)
        {
            Console.OutputEncoding = Encoding.UTF8;
            if (args is ["--cleanup"]) return ServicePaths.Cleanup();
            var code = await RegisterAsync(args, Console.Out, new Registration(null, Registration.RevitServerPath), ServicePaths.Config, ServicePaths.Prepare);
            if (code == 0) ServicePaths.MarkConnected();
            return code;
        }

        // Revit Server важнее: под нагрузкой уступаем ему процессор.
        using (var process = Process.GetCurrentProcess()) process.PriorityClass = ProcessPriorityClass.BelowNormal;
        ServicePaths.Prepare();

        var builder = Host.CreateApplicationBuilder();
        builder.Logging.ClearProviders();
        builder.Logging.AddProvider(new FileLoggerProvider(ServicePaths.Logs));
        builder.Logging.SetMinimumLevel(LogLevel.Information);
        builder.Services.AddWindowsService(options => options.ServiceName = ServiceName);
        builder.Services.AddHostedService<AgentService>();
        using var host = builder.Build();
        await host.RunAsync();
        return 0;
    }

    internal static async Task<int> RegisterAsync(string[] args, TextWriter output, Registration registration, AgentConfigFile file, Action prepare)
    {
        var server = Value("--server");
        var code = Value("--code");
        if (!args.Contains("--register", StringComparer.OrdinalIgnoreCase) || string.IsNullOrWhiteSpace(server) || string.IsNullOrWhiteSpace(code))
        {
            await output.WriteLineAsync("Использование: ToadFlow.RevitServerAgent.exe --register --server <адрес ToadFlow> --code <код подключения RS-…>");
            return 2;
        }

        try
        {
            // Сначала права на папку: код одноразовый, и потратить его, не сумев сохранить ключ, — хуже всего.
            prepare();
            file.Save(await registration.RegisterAsync(server, code, Environment.MachineName));
            await output.WriteLineAsync($"Агент Revit Server подключён к {server.Trim().TrimEnd('/')}");
            return 0;
        }
        catch (AgentRegistrationException exception)
        {
            await output.WriteLineAsync(exception.Message);
            return 1;
        }
        catch (UnauthorizedAccessException)
        {
            await output.WriteLineAsync("Нужны права администратора");
            return 3;
        }

        string? Value(string name)
        {
            var index = Array.FindIndex(args, a => string.Equals(a, name, StringComparison.OrdinalIgnoreCase));
            return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
        }
    }
}
