using System.Net;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Server.Tests.Infrastructure;
using ToadFlow.Server.Usage.RevitServers;
using static ToadFlow.Server.Tests.Infrastructure.RevitServerFixtures;

namespace ToadFlow.Server.Tests;

public class RevitServerQueryTests : ServerTest
{
    private const string Path1 = "Проект/АР.rvt";

    /// <summary>Начало ожидания: ровная минута два часа назад.</summary>
    private static readonly DateTimeOffset Start = Floor(DateTimeOffset.UtcNow.AddHours(-2));

    private static DateTimeOffset Floor(DateTimeOffset at) => new(at.Ticks - at.Ticks % TimeSpan.TicksPerMinute, TimeSpan.Zero);

    private Guid _id;
    private HttpClient _agent = null!;
    private HttpClient _viewer = null!;

    private async Task ConnectAsync()
    {
        (_id, _agent) = await ConnectServerAsync(Server, await AdminAsync());
        _viewer = await ClientAsync(UserRole.Viewer);
        await SendServerAsync(_agent, ServerInfo(), Models(true, (Model1, Path1), (Model2, "Проект/КР.rvt")));
    }

    /// <summary>Ожидание человека на WS-01 длиной минуту, присланное ToadTools.</summary>
    private async Task<Guid> WaitAsync(string path = "RSN://srv-01/Проект/АР.rvt", string kind = "Sync", string? storage = null)
    {
        var id = Guid.NewGuid();
        await UsageFixtures.SendAsync(await ClientAsync(UserRole.Designer), UsageFixtures.Operation(id, kind, Start, 60_000, modelPath: path, storage: storage));
        return id;
    }

    private async Task<JsonNode> GetAsync(string path) => JsonNode.Parse(await _viewer.GetStringAsync(path))!;

    private async Task<(string State, string[] Reasons, JsonNode Body)> CaseAsync(Guid id)
    {
        var body = await GetAsync($"/api/usage/waits/cases/{id}/server");
        return (body["state"]!.GetValue<string>(), body["reasons"]!.AsArray().Select(r => r!.GetValue<string>()).ToArray(), body);
    }

    [Test]
    public async Task Case_CalmServer_Elsewhere()
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Load(Start), ServerOperation(Start.AddSeconds(5), 50, serverMs: 4000));

        var found = await CaseAsync(await WaitAsync());

        found.State.ShouldBe("Found");
        found.Reasons.ShouldBe(["Elsewhere"]);
        found.Body["operation"]!["serverMs"]!.GetValue<long>().ShouldBe(4000);
        found.Body["server"]!["name"]!.GetValue<string>().ShouldBe(Server1);
    }

    [Test]
    public async Task Case_EveryReason()
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Load(Start, cpu: 85), ServerOperation(Start, 60, serverMs: 31_000, redos: 1, redoMs: 65_000, redoUser: "petrova", redoMachine: "WS-02"),
            ServerOperation(Start.AddSeconds(10), 20, "Stall", method: "readAllPermissionsUpdates_Stream"),
            ServerOperation(Start.AddSeconds(5), 30, machine: "WS-02", user: "petrova"));

        var found = await CaseAsync(await WaitAsync());

        found.Reasons.ShouldBe(["Stall", "Redo", "ServerBusy", "HighLoad"]);
        found.Body["operation"]!["redoPerson"]!["name"]!.GetValue<string>().ShouldBe("petrova");
        found.Body["others"]!.AsArray().Count.ShouldBe(1);
        found.Body["stalls"]!.AsArray().Count.ShouldBe(1);
    }

    [Test]
    [Arguments(84.9, 24.9, "Elsewhere")]
    [Arguments(20, 25, "HighLoad")]
    [Arguments(85, 3, "HighLoad")]
    public async Task Case_LoadThresholds(double cpu, double latency, string reason)
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Load(Start, cpu, latency), ServerOperation(Start, 60));
        (await CaseAsync(await WaitAsync())).Reasons.ShouldBe([reason]);
    }

    [Test]
    [Arguments("RSN://SRV-01/Проект/АР.rvt")]
    [Arguments("RSN://srv-01.office.local/Проект/АР.rvt")]
    [Arguments("RSN://10.0.0.5/Проект/АР.rvt")]
    public async Task Case_ServerFoundByAnyName(string path)
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Load(Start), ServerOperation(Start, 60));
        (await CaseAsync(await WaitAsync(path))).State.ShouldBe("Found");
    }

    /// <summary>Часы машины и сервера расходятся до двух минут — операция ещё та же; дальше — уже другая.</summary>
    [Test]
    [Arguments(170, "Found")]
    [Arguments(200, "NoOperation")]
    public async Task Case_ClockSlack(int seconds, string state)
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Load(Start), ServerOperation(Start.AddSeconds(seconds), 30));
        (await CaseAsync(await WaitAsync())).State.ShouldBe(state);
    }

    [Test]
    public async Task Case_NothingKnown_NoGuesses()
    {
        await ConnectAsync();
        var other = await CaseAsync(await WaitAsync("RSN://srv-99/Проект/АР.rvt"));
        other.State.ShouldBe("NoServer");
        (await CaseAsync(await WaitAsync(@"D:\Проект\АР.rvt"))).State.ShouldBe("NoServer");

        var wait = await WaitAsync();
        var none = await CaseAsync(wait);
        none.State.ShouldBe("NoData");
        none.Reasons.ShouldBeEmpty();

        // Чужая модель и чужая машина за операцию человека не выдаются
        await SendServerAsync(_agent, Load(Start), ServerOperation(Start, 60, model: Model2), ServerOperation(Start, 60, machine: "WS-09"));
        var foreign = await CaseAsync(wait);
        foreign.State.ShouldBe("NoOperation");
        foreign.Reasons.ShouldBeEmpty();
    }

    /// <summary>Операция есть, а нагрузки за это время нет: сказать «сервер ни при чём» нельзя.</summary>
    [Test]
    public async Task Case_OperationWithoutLoad_NoVerdict()
    {
        await ConnectAsync();
        await SendServerAsync(_agent, ServerOperation(Start, 60));
        var found = await CaseAsync(await WaitAsync());
        found.State.ShouldBe("Found");
        found.Reasons.ShouldBeEmpty();
    }

    [Test]
    public async Task ListAndCard()
    {
        await ConnectAsync();
        var minute = Floor(DateTimeOffset.UtcNow.AddMinutes(-1));
        await SendServerAsync(_agent, Load(minute, 42), Calls(minute, people: 7), ServerOperation(Start, 40, serverMs: 10_000), ServerOperation(Start, 20, "Stall", method: "X"));

        var row = (await GetAsync("/api/usage/servers")).AsArray().ShouldHaveSingleItem()!;
        row["online"]!.GetValue<bool>().ShouldBeTrue();
        row["peopleNow"]!.GetValue<int>().ShouldBe(7);
        row["cpu"]!.GetValue<double>().ShouldBe(42);
        row["syncs"]!.GetValue<int>().ShouldBe(1);
        row["disks"]![0]!["drive"]!.GetValue<string>().ShouldBe("D:");

        var card = await GetAsync($"/api/usage/servers/{_id}");
        card["syncMedianMs"]!.GetValue<double>().ShouldBe(40_000);
        card["syncServerShare"]!.GetValue<double>().ShouldBe(0.25, 0.001);
        card["stalls"]!.GetValue<int>().ShouldBe(1);
        card["methods"]![0]!["name"]!.GetValue<string>().ShouldBe("DownloadFile");
        card["services"]![0]!["running"]!.GetValue<bool>().ShouldBeTrue();
        (await _viewer.GetAsync($"/api/usage/servers/{Guid.NewGuid()}")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }

    [Test]
    public async Task Load_ShortByMinutes_LongByHours_GapsAreEmpty()
    {
        await ConnectAsync();
        await WaitAsync();
        await SendServerAsync(_agent, Load(Start, 50));
        var day = DateOnly.FromDateTime(DateTime.UtcNow);

        var brief = await GetAsync($"/api/usage/servers/{_id}/load?from={day.AddDays(-1):yyyy-MM-dd}&to={day.AddDays(0):yyyy-MM-dd}");
        brief["stepMinutes"]!.GetValue<int>().ShouldBe(5);
        var points = brief["points"]!.AsArray();
        points.Count(p => p!["cpu"]?.GetValue<double>() == 50).ShouldBe(1);
        points.Count(p => p!["cpu"] is null).ShouldBe(points.Count - 1);
        points.Sum(p => p!["waitMs"]!.GetValue<long>()).ShouldBe(60_000);

        var month = await GetAsync($"/api/usage/servers/{_id}/load");
        month["stepMinutes"]!.GetValue<int>().ShouldBe(60);
        month["points"]!.AsArray().Count(p => p!["cpu"]?.GetValue<double>() == 50).ShouldBe(1);
        (await GetAsync($"/api/usage/servers/{_id}/load?from={day.AddDays(-89):yyyy-MM-dd}"))["points"]!.AsArray().Count.ShouldBeLessThanOrEqualTo(750);
    }

    [Test]
    public async Task Operations_PersonByMachine_FallsBackToLogin()
    {
        await ConnectAsync();
        var designer = await ClientAsync(UserRole.Designer);
        await UsageFixtures.SendAsync(designer, UsageFixtures.Session(startedAt: Start.AddHours(-1)));
        await SendServerAsync(_agent, ServerOperation(Start, 60, user: "BIM-user"), ServerOperation(Start, 300, machine: "WS-77", user: "petrova", redos: 1));

        var rows = (await GetAsync($"/api/usage/servers/{_id}/operations?order=long")).AsArray();
        rows.Select(r => r!["person"]!["name"]!.GetValue<string>()).ShouldBe(["petrova", $"Тест {UserRole.Designer}"]);
        rows[0]!["modelPath"]!.GetValue<string>().ShouldBe(Path1);
        (await GetAsync($"/api/usage/servers/{_id}/operations?redos=true&kind=Sync&model={Model1}")).AsArray().Count.ShouldBe(1);
        (await GetAsync($"/api/usage/servers/{_id}/operations?kind=Reload")).AsArray().ShouldBeEmpty();
    }

    [Test]
    public async Task Models_Growth_Locks_Errors()
    {
        await ConnectAsync();
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        await SendServerAsync(_agent, ModelDay(today.AddDays(-60), sizeBytes: 100), ModelDay(today.AddDays(-2), sizeBytes: 180), ServerOperation(Start, 10),
            Locks(2024, (Path1, Start)), Error(Start, count: 2), Error(Start.AddMinutes(1), count: 3));

        var model = (await GetAsync($"/api/usage/servers/{_id}/models")).AsArray().Single(m => m!["path"]!.GetValue<string>() == Path1)!;
        model["growthBytes"]!.GetValue<long>().ShouldBe(80);
        model["versions"]!.GetValue<int>().ShouldBe(4);
        model["syncs"]!.GetValue<int>().ShouldBe(1);
        model["authors"]!.AsArray().Count.ShouldBe(2);
        var held = (await GetAsync($"/api/usage/servers/{_id}/locks")).AsArray().ShouldHaveSingleItem()!;
        held["user"]!.GetValue<string>().ShouldBe("ivanov");
        held["options"]!.GetValue<int>().ShouldBe(131);
        held["lockType"]!.GetValue<int>().ShouldBe(0);
        (await GetAsync($"/api/usage/servers/{_id}/errors")).AsArray().ShouldHaveSingleItem()!["count"]!.GetValue<int>().ShouldBe(5);
    }

    /// <summary>Агент 3.9.0 тип блокировки не присылает.</summary>
    [Test]
    public async Task Locks_OldAgent_TypeUnknown()
    {
        await ConnectAsync();
        var item = Locks(2024, (Path1, Start));
        var sent = item["locks"]!.AsArray()[0]!.AsObject();
        sent.Remove("options");
        sent.Remove("lockType");
        await SendServerAsync(_agent, item);

        var held = (await GetAsync($"/api/usage/servers/{_id}/locks")).AsArray().ShouldHaveSingleItem()!;
        held["options"].ShouldBeNull();
        held["lockType"].ShouldBeNull();
    }

    private async Task<JsonArray> LocksAsync() => (await GetAsync($"/api/usage/servers/{_id}/locks")).AsArray();

    private async Task<int> LockCountAsync() => (await GetAsync($"/api/usage/servers/{_id}"))["locks"]!.GetValue<int>();

    [Test]
    public async Task AdminLocks_SinceFirstSeen_GoneWhenUnlocked()
    {
        await ConnectAsync();
        var first = DateTimeOffset.UtcNow.AddMinutes(-40);
        await SendServerAsync(_agent, AdminLocks(2024, first, @"Проект\АР.rvt", "Проект/КР.rvt"));
        await SendServerAsync(_agent, AdminLocks(2024, first.AddMinutes(5), "Проект/АР.rvt"));

        var held = (await LocksAsync()).ShouldHaveSingleItem()!;
        held["admin"]!.GetValue<bool>().ShouldBeTrue();
        held["path"]!.GetValue<string>().ShouldBe("Проект/АР.rvt");
        held["since"]!.GetValue<DateTimeOffset>().ShouldBe(first, TimeSpan.FromMilliseconds(1));
        held["seenAt"]!.GetValue<DateTimeOffset>().ShouldBe(first.AddMinutes(5), TimeSpan.FromMilliseconds(1));

        // Операция с той же моделью не затирает блокировку, а снимок прежнего агента про админку ничего не знает
        await SendServerAsync(_agent, Locks(2024, (Path1, Start)));
        (await LocksAsync()).Select(l => l!["admin"]!.GetValue<bool>()).ShouldBe([true, false]);
        (await LockCountAsync()).ShouldBe(1);

        await SendServerAsync(_agent, AdminLocks(2024, DateTimeOffset.UtcNow));
        (await LocksAsync()).ShouldBeEmpty();
        (await LockCountAsync()).ShouldBe(0);
    }

    private async Task<string[]> AttentionAsync()
    {
        var services = Server.Services.CreateAsyncScope();
        await using (services) return (await RsAttention.ListAsync(services.ServiceProvider, CancellationToken.None)).Select(i => i.Text).ToArray();
    }

    [Test]
    public async Task Attention_CalmServer_Silent_ThenEveryProblem()
    {
        await ConnectAsync();
        await SendServerAsync(_agent, Locks(2024, (Path1, DateTimeOffset.UtcNow.AddMinutes(-20))));
        (await AttentionAsync()).ShouldBeEmpty();

        // Запись о давно начатой операции — не блокировка: Revit Server забывает такие сам
        await SendServerAsync(_agent, Locks(2024, (Path1, DateTimeOffset.UtcNow.AddHours(-6))), AdminLocks(2022, DateTimeOffset.UtcNow.AddMinutes(-20), Path1));
        (await AttentionAsync()).ShouldBeEmpty();

        await SendServerAsync(_agent, AdminLocks(2024, DateTimeOffset.UtcNow.AddMinutes(-31), Path1), Error(DateTimeOffset.UtcNow, "DataStorageModelLockDBCorruptedException"),
            ServerInfo(disks: [new { drive = "C:", totalBytes = 500L << 30, freeBytes = 60L << 30 }, new { drive = "D:", totalBytes = 70L << 30, freeBytes = 9L << 30 }],
                services: [new { name = "AutoSync", year = 2024, running = false }, new { name = "IIS", year = (int?)null, running = true }]));
        var texts = await AttentionAsync();
        texts.Length.ShouldBe(4);
        texts.ShouldContain(t => t.Contains("не работает AutoSync 2024"));
        texts.ShouldContain(t => t.Contains("на диске D: осталось 9 ГБ"));
        texts.ShouldContain(t => t.Contains("1 модель заблокирована в админке Revit Server дольше 30 мин"));
        texts.ShouldContain(t => t.Contains("повреждена база блокировок"));

        await DbAsync(db => db.Set<RsServer>().ExecuteUpdateAsync(s => s.SetProperty(x => x.LastSeenAt, DateTimeOffset.UtcNow.AddMinutes(-11))));
        (await AttentionAsync()).ShouldHaveSingleItem().ShouldContain("нет данных 11 мин");
        await DbAsync(db => db.Set<RsServer>().ExecuteUpdateAsync(s => s.SetProperty(x => x.IsDisabled, true)));
        (await AttentionAsync()).ShouldBeEmpty();
    }

    [Test]
    public async Task Designer_403()
    {
        (await (await ClientAsync(UserRole.Designer)).GetAsync("/api/usage/servers")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
    }
}
