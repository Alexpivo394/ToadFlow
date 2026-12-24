using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Shouldly;
using ToadFlow.Agent.Config;
using ToadFlow.RevitServer.Agent.Load;
using ToadFlow.RevitServer.Agent.Models;
using ToadFlow.RevitServer.Agent.Servers;
using ToadFlow.RevitServer.Agent.Tests.Log;
using ToadFlow.RevitServer.Agent.Tests.Models;
using ToadFlow.Server.Tests.Infrastructure;

namespace ToadFlow.RevitServer.Agent.Tests;

/// <summary>Служба целиком против настоящего сервера ToadFlow: выдуманный Revit Server на диске, настоящие приём и запросы.</summary>
public class AgentEndToEndTests : ServerTest
{
    private readonly TempFolder _temp = new();
    private readonly FakeRest _rest = new();
    private bool _loadBroken;

    private sealed record CodeBody(string Code);

    private sealed class Load(AgentEndToEndTests test) : ILoadSource
    {
        private uint _step;

        public LoadSnapshot Read(DateTimeOffset at)
        {
            if (test._loadBroken) throw new InvalidOperationException("счётчики сломаны");
            _step++;
            return new LoadSnapshot(at, _step * 50, _step * 100, 8000, 1500, _step * 1000, _step * 1000,
                [new DiskCounters("D:", _step * 30_000, _step, 10_000_000, 0, 100L << 30, 40L << 30)]);
        }
    }

    private sealed class Services : IServiceState
    {
        public List<ServiceInfo> Read(IEnumerable<int> years) => [new("IIS", null, true), .. years.Select(y => new ServiceInfo("AutoSync", y, true))];
    }

    private string Log => Path.Combine(_temp.Path, @"Data\Autodesk\Revit Server 2024\Logs\ModelService.log");

    private void Append(string text)
    {
        using var stream = new FileStream(Log, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
        stream.Write(Encoding.UTF8.GetBytes(text));
    }

    private AgentRuntime Runtime(AgentConfig config, HttpMessageHandler? http = null)
    {
        var fast = TimeSpan.FromMilliseconds(100);
        return new AgentRuntime(config,
            new AgentEnvironment(Path.Combine(_temp.Path, "Agent"), "SRV-01", "3.9.0",
                new RevitServerDetector(Path.Combine(_temp.Path, "Data"), Path.Combine(_temp.Path, "Programs")), new Load(this), new Services(),
                new HttpClient(http ?? Server.Server.CreateHandler()), new RestClient(new HttpClient(_rest), TimeSpan.Zero)),
            new Intervals { Log = fast, Load = fast, Info = fast, Send = fast, SendRetry = fast, Models = fast, Locks = fast }, TimeProvider.System, NullLogger.Instance);
    }

    private static async Task RunUntilAsync(AgentRuntime runtime, Func<Task<bool>> done, string what)
    {
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        var until = DateTime.UtcNow.AddSeconds(30);
        while (!await done())
        {
            if (run.IsCompleted) await run;
            if (DateTime.UtcNow > until) throw new TimeoutException($"Не дождались: {what}");
            await Task.Delay(100);
        }

        await stop.CancelAsync();
        await run;
    }

    /// <summary>Лог с синхронизациями, идущими сейчас: старые минуты сервер не принимает.</summary>
    private static string Recent(params double[] minutesAgo)
    {
        var log = new SyntheticLog();
        foreach (var ago in minutesAgo) log.Sync((DateTime.Now.AddMinutes(-ago) - SyntheticLog.Start).TotalSeconds);
        return log.Text;
    }

    [Test]
    public async Task RevitServer_ToAnalytics_ThroughOutageAndRestart()
    {
        using var _ = _temp;
        _temp.File(@"Data\Autodesk\Revit Server 2024\Logs\ModelService.log", "\n");
        _temp.File(@"Store\Projects\super.lock");
        _temp.Folder(@"Store\Projects\Проект\АР.rvt\Data");
        _temp.File(@"Programs\Autodesk\Revit Server 2024\Web.config", $"<add value=\"{_temp.Path}\\Store\\Projects\"/>");
        _rest.Model("Проект/АР.rvt", SyntheticLog.Model, (DateTimeOffset.UtcNow.AddDays(-4), 100, "ivanov"), (DateTimeOffset.UtcNow.AddDays(-2), 150, "ivanov"));
        _rest.Lock("Проект/АР.rvt", DateTimeOffset.UtcNow.AddHours(-1));

        // Подключение той же командой, что у установщика
        var admin = await AdminAsync();
        var code = (await (await admin.PostAsync("/api/usage/servers/registration-codes", null)).ReadJsonAsync<CodeBody>()).Code;
        var file = new AgentConfigFile(Path.Combine(_temp.Path, "Agent"), "test"u8.ToArray());
        var registration = new Registration(Server.Server.CreateHandler(), Registration.RevitServerPath);
        var output = new StringWriter();
        (await Program.RegisterAsync(["--register", "--server", "http://localhost/", "--code", code.ToLowerInvariant()], output, registration, file, () => { })).ShouldBe(0, output.ToString());
        (await Program.RegisterAsync(["--register", "--server", "http://localhost/", "--code", code], output, registration, file, () => { })).ShouldBe(1);
        (await Program.RegisterAsync(["--register"], output, registration, file, () => { })).ShouldBe(2);
        var config = file.Load()!;

        async Task<JsonArray> Get(string path) => JsonNode.Parse(await admin.GetStringAsync($"/api/usage/servers{path}"))!.AsArray();
        var id = (await Get("")).ShouldHaveSingleItem()!["id"]!.ToString();

        // Связи с ToadFlow нет: служба работает и копит
        var down = Runtime(config, new Offline());
        await RunUntilAsync(down, () => Task.FromResult(Directory.Exists(Path.Combine(_temp.Path, @"Agent\queue")) && _rest.Asked.Count > 2), "первый проход");
        (await Get($"/{id}/models")).ShouldBeEmpty();
        Append(Recent(5, 3));
        await RunUntilAsync(Runtime(config, new Offline()), async () =>
        {
            await Task.CompletedTask;
            return Directory.GetFiles(Path.Combine(_temp.Path, @"Agent\queue"), "*.json").Any(f => ReadShared(f).Contains("\"Sync\""));
        }, "операции в очереди");

        // Связь появилась: всё доходит, дважды перезапущенная служба ничего не удвоила
        File.Move(Log, Log + ".7");
        Append(Recent(2));
        await RunUntilAsync(Runtime(config), async () => (await Get($"/{id}/operations")).Count >= 3 && (await Get($"/{id}/locks")).Count == 1, "данные на сервере");

        (await Get($"/{id}/operations")).Select(o => o!["kind"]!.ToString()).ShouldBe(["Sync", "Sync", "Sync"]);
        (await Get($"/{id}/operations"))[0]!["modelPath"]!.ToString().ShouldBe("Проект/АР.rvt");
        var model = (await Get($"/{id}/models")).ShouldHaveSingleItem()!;
        ((long)model["growthBytes"]!).ShouldBe(50);
        var row = (await Get("")).ShouldHaveSingleItem()!;
        ((bool)row["online"]!).ShouldBeTrue();
        row["years"]!.AsArray().Select(y => (int)y!).ShouldBe([2024]);
        row["agentVersion"]!.ToString().ShouldBe("3.9.0");
        (await Get($"/{id}/errors")).ShouldBeEmpty();
        _rest.Violations.ShouldBeEmpty();
    }

    /// <summary>Сломался один сборщик: на карточке видно какой, остальное идёт.</summary>
    [Test]
    public async Task BrokenCollector_Visible_OthersWork()
    {
        using var _ = _temp;
        _loadBroken = true;
        _temp.File(@"Data\Autodesk\Revit Server 2024\Logs\ModelService.log", "\n");
        var (id, client) = await RevitServerFixtures.ConnectServerAsync(Server, await AdminAsync());
        var config = new AgentConfig("http://localhost", id, client.DefaultRequestHeaders.GetValues("X-Agent-Key").Single());
        var admin = await AdminAsync();
        Append(Recent(4)); // до первого чтения: прошлое не разбирается

        JsonNode card = null!;
        await RunUntilAsync(Runtime(config), async () =>
        {
            card = JsonNode.Parse(await admin.GetStringAsync($"/api/usage/servers/{id}"))!;
            return card["collectors"]!.AsArray().Any(c => c!["name"]!.ToString() == "load" && !(bool)c["ok"]!);
        }, "состояние сборщиков");

        JsonNode State(string name) => card["collectors"]!.AsArray().Single(c => c!["name"]!.ToString() == name)!;
        State("load")["message"]!.ToString().ShouldBe("счётчики сломаны");
        ((bool)State("log")["ok"]!).ShouldBeTrue();
        State("models")["message"]!.ToString().ShouldContain("не найдена");
        card["services"]!.AsArray().Count.ShouldBe(2);
        JsonNode.Parse(await admin.GetStringAsync($"/api/usage/servers/{id}/operations"))!.AsArray().ShouldBeEmpty();
    }

    private static string ReadShared(string file)
    {
        try
        {
            return File.ReadAllText(file);
        }
        catch (IOException)
        {
            return "";
        }
    }

    private sealed class Offline : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => throw new HttpRequestException("нет связи");
    }
}
