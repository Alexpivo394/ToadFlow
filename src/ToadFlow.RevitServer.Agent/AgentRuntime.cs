using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Win32;
using ToadFlow.Agent.Config;
using ToadFlow.RevitServer.Agent.Load;
using ToadFlow.RevitServer.Agent.Log;
using ToadFlow.RevitServer.Agent.Models;
using ToadFlow.RevitServer.Agent.Queue;
using ToadFlow.RevitServer.Agent.Servers;

namespace ToadFlow.RevitServer.Agent;

/// <summary>Как часто что собирается; тесты ускоряют.</summary>
public sealed record Intervals
{
    public TimeSpan Log { get; init; } = TimeSpan.FromSeconds(5);
    public TimeSpan Load { get; init; } = TimeSpan.FromSeconds(10);
    public TimeSpan Info { get; init; } = TimeSpan.FromMinutes(1);
    public TimeSpan Send { get; init; } = TimeSpan.FromSeconds(15);
    public TimeSpan SendRetry { get; init; } = TimeSpan.FromMinutes(1);
    public TimeSpan Models { get; init; } = TimeSpan.FromHours(1);
    public TimeSpan Locks { get; init; } = TimeSpan.FromMinutes(5);
}

/// <summary>Чем служба пользуется снаружи себя.</summary>
/// <param name="Data">Папка службы.</param>
/// <param name="Http">Связь с ToadFlow.</param>
/// <param name="Rest">Связь с Revit Server на этой машине.</param>
public sealed record AgentEnvironment(string Data, string MachineName, string Version, RevitServerDetector Detector, ILoadSource Load, IServiceState Services, HttpClient Http,
    RestClient Rest);

/// <summary>
///     Работа службы: каждый сборщик крутится сам по себе, сбой одного виден в «Состоянии» и не останавливает остальных.
/// </summary>
public sealed class AgentRuntime(AgentConfig config, AgentEnvironment environment, Intervals intervals, TimeProvider time, ILogger logger)
{
    private readonly DiskQueue _queue = new(Path.Combine(environment.Data, "queue"), time);
    private readonly Dictionary<string, string?> _failures = [];
    private volatile IReadOnlyList<YearAgent> _years = [];

    private sealed record YearAgent(RevitServerInstance Server, IReadOnlyList<LogCollector> Logs, ModelCollector? Models, LockCollector? Locks);

    public async Task RunAsync(CancellationToken ct)
    {
        Detect();
        var load = new LoadCollector(environment.Load);
        var sender = new Sender(_queue, environment.Http, config, environment.Version, logger);
        try
        {
            await Task.WhenAll(
                Loop("load", intervals.Load, () =>
                {
                    if (load.Sample(time.GetUtcNow()) is { } item) _queue.Add([item]);
                    return Task.FromResult(intervals.Load);
                }, ct),
                Loop("log", intervals.Log, () => Task.FromResult(ReadLogs()), ct),
                Loop("models", intervals.Models, () => CollectModelsAsync(ct), ct),
                Loop("locks", intervals.Locks, () => CollectLocksAsync(ct), ct),
                Loop("info", intervals.Info, () =>
                {
                    _queue.Add([Info(load.Last)]);
                    return Task.FromResult(intervals.Info);
                }, ct),
                Loop("send", intervals.Send, async () => await sender.SendAsync(ct) ? intervals.Send : intervals.SendRetry, ct));
        }
        finally
        {
            foreach (var log in _years.SelectMany(y => y.Logs)) log.Dispose();
        }
    }

    /// <param name="step">Возвращает паузу до следующего шага.</param>
    private async Task Loop(string name, TimeSpan retry, Func<Task<TimeSpan>> step, CancellationToken ct)
    {
        await Task.Yield();
        while (!ct.IsCancellationRequested)
        {
            var pause = retry;
            try
            {
                pause = await step();
                Failure(name, null);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (Exception exception)
            {
                Failure(name, exception);
            }

            try
            {
                await Task.Delay(pause, time, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    private void Failure(string name, Exception? exception)
    {
        lock (_failures)
        {
            var before = _failures.GetValueOrDefault(name);
            _failures[name] = exception?.Message;
            if (exception is not null && exception.Message != before) logger.LogError(exception, "Сборщик {Name}: сбой", name);
            else if (exception is null && before is not null) logger.LogInformation("Сборщик {Name}: снова работает", name);
        }
    }

    /// <summary>Новый год Revit Server подхватывается без перезапуска службы, удалённый — уходит.</summary>
    private void Detect()
    {
        var found = environment.Detector.Find();
        var years = _years;
        if (found.SequenceEqual(years.Select(y => y.Server))) return;
        _years = found.Select(server => years.FirstOrDefault(y => y.Server == server) ?? Create(server)).ToList();
        logger.LogInformation("Revit Server на машине: {Servers}", string.Join("; ", found.Select(s => $"{s.Year}, модели: {s.Models ?? "папка не найдена"}")));
        foreach (var gone in years.Except(_years)) lock (gone) foreach (var log in gone.Logs) log.Dispose();
    }

    private YearAgent Create(RevitServerInstance server)
    {
        var activity = new ModelActivity();
        string State(string name) => Path.Combine(environment.Data, "state", $"{server.Year}-{name}.json");
        var logs = new[] { "ModelService", "AdminService", "AdminRESTService" }.Select(name =>
            new LogCollector(Path.Combine(server.Logs, name + ".log"), server.Year, environment.MachineName, State(name), _queue.Add, activity)).ToList();
        var models = server.Models is null ? null : new ModelCollector(server.Year, server.Models, environment.Rest, State("models"), _queue.Add);
        return new YearAgent(server, logs, models, models is null ? null : new LockCollector(server.Year, environment.Rest, activity, () => models.Paths, _queue.Add));
    }

    private TimeSpan ReadLogs()
    {
        var done = true;
        Exception? failure = null;
        foreach (var year in _years)
            lock (year)
                foreach (var log in year.Logs)
                    try
                    {
                        done &= log.Step(time.GetLocalNow().DateTime);
                    }
                    catch (Exception exception)
                    {
                        failure ??= exception; // остальные логи читаем всё равно
                    }

        if (failure is not null) throw new InvalidOperationException(failure.Message, failure);
        // Отстали — догоняем частями с передышкой: процессор нужен людям, а не нам.
        return done ? intervals.Log : TimeSpan.FromMilliseconds(500);
    }

    private async Task<TimeSpan> CollectModelsAsync(CancellationToken ct)
    {
        await EachAsync(_years.Where(y => y.Models is not null), y => y.Models!.CollectAsync(time.GetUtcNow(), ct), ct);
        return intervals.Models;
    }

    /// <summary>Сбой одного года не отменяет остальные: ошибка бросается после них.</summary>
    private static async Task EachAsync(IEnumerable<YearAgent> years, Func<YearAgent, Task> collect, CancellationToken ct)
    {
        Exception? failure = null;
        foreach (var year in years)
            try
            {
                await collect(year);
            }
            catch (Exception exception) when (!ct.IsCancellationRequested)
            {
                failure ??= exception;
            }

        if (failure is not null) throw new InvalidOperationException(failure.Message, failure);
    }

    private async Task<TimeSpan> CollectLocksAsync(CancellationToken ct)
    {
        var years = _years.Where(y => y.Locks is not null).ToList();
        var ready = years.All(y => y.Models!.Paths.Count > 0);
        await EachAsync(years, y => y.Locks!.CollectAsync(time.GetUtcNow(), ct), ct);
        // Список моделей ещё собирается — не ждать лишние пять минут после него.
        return ready || intervals.Locks < TimeSpan.FromSeconds(30) ? intervals.Locks : TimeSpan.FromSeconds(30);
    }

    private JsonObject Info(LoadSnapshot? load)
    {
        Detect();
        var years = _years;
        List<ServiceInfo> services;
        try
        {
            services = environment.Services.Read(years.Select(y => y.Server.Year));
            Failure("services", null);
        }
        catch (Exception exception)
        {
            services = [];
            Failure("services", exception);
        }

        return new JsonObject
        {
            ["type"] = "server",
            ["at"] = time.GetUtcNow(),
            ["os"] = MachineInfo.Os,
            ["cpu"] = MachineInfo.Cpu,
            ["cores"] = Environment.ProcessorCount,
            ["ramMb"] = WindowsLoadSource.RamMb(),
            ["addresses"] = Array(MachineInfo.Addresses()),
            ["years"] = Array(years.Select(y => y.Server.Year)),
            ["logBytes"] = years.Sum(y => MachineInfo.FolderBytes(y.Server.Logs)),
            ["disks"] = Array(load?.Disks.Select(d => new { d.Drive, d.TotalBytes, d.FreeBytes }) ?? []),
            ["services"] = Array(services),
            ["collectors"] = Array(Statuses(years))
        };
    }

    private List<CollectorStatus> Statuses(IReadOnlyList<YearAgent> years)
    {
        var statuses = new List<CollectorStatus>();
        lock (_failures)
        {
            CollectorStatus Own(string name) => new(name, null, _failures.GetValueOrDefault(name) is null, _failures.GetValueOrDefault(name));
            statuses.Add(Own("load"));
            statuses.Add(Own("services"));
            foreach (var year in years)
            {
                statuses.Add(Merge(year.Logs[0].Status, "log"));
                var missing = new CollectorStatus("models", year.Server.Year, false, "папка моделей не найдена в настройках Revit Server");
                statuses.Add(Merge(year.Models?.Status ?? missing, "models"));
                statuses.Add(Merge(year.Locks?.Status ?? missing with { Name = "locks" }, "locks"));
            }
        }

        return statuses;

        // Сбой всего цикла важнее того, что сборщик думал о себе в прошлый раз.
        CollectorStatus Merge(CollectorStatus status, string loop) => _failures.GetValueOrDefault(loop) is { } failure ? status with { Ok = false, Message = failure } : status;
    }

    private static JsonNode Array<T>(IEnumerable<T> values) => JsonSerializer.SerializeToNode(values.ToList(), JsonSerializerOptions.Web)!;
}

/// <summary>Что за машина: не меняется или меняется редко.</summary>
internal static class MachineInfo
{
    public static string? Os { get; } = Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "ProductName", null) as string;

    public static string? Cpu { get; } = (Registry.GetValue(@"HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString", null) as string)?.Trim();

    /// <summary>Адреса и полные имена: в пути модели сервер может быть назван любым из них.</summary>
    public static IEnumerable<string> Addresses()
    {
        var addresses = NetworkInterface.GetAllNetworkInterfaces()
            .Where(c => c.OperationalStatus == OperationalStatus.Up && c.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .SelectMany(c => c.GetIPProperties().UnicastAddresses).Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork).Select(a => a.Address.ToString());
        return addresses.Distinct().Take(20);
    }

    public static long FolderBytes(string folder)
    {
        try
        {
            return new DirectoryInfo(folder).EnumerateFiles().Sum(f => f.Length);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return 0;
        }
    }
}
