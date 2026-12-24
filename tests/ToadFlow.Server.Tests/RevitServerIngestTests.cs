using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using ToadFlow.Server.Tests.Infrastructure;
using ToadFlow.Server.Usage.Maintenance;
using ToadFlow.Server.Usage.RevitServers;
using static ToadFlow.Server.Tests.Infrastructure.RevitServerFixtures;
using IngestAnswer = ToadFlow.Server.Tests.Infrastructure.UsageFixtures.IngestAnswer;

namespace ToadFlow.Server.Tests;

public class RevitServerIngestTests : ServerTest
{
    private static readonly DateTimeOffset Hour = Floor(DateTimeOffset.UtcNow.AddHours(-3));

    private static DateTimeOffset Floor(DateTimeOffset at) => new(at.Ticks - at.Ticks % TimeSpan.TicksPerHour, TimeSpan.Zero);

    private Task<List<T>> RowsAsync<T>() where T : class => DbAsync(db => db.Set<T>().AsNoTracking().ToListAsync());

    private async Task<HttpClient> ConnectAsync(string name = Server1) => (await ConnectServerAsync(Server, await AdminAsync(), name)).Client;

    [Test]
    public async Task EveryKind_Stored_RepeatChangesNothing()
    {
        var agent = await ConnectAsync();
        JsonObject[] items =
        [
            ServerInfo(), Load(Hour, 40), Calls(Hour), ServerOperation(Hour, 30), Error(Hour), Models(true, (Model1, "Проект\\АР.rvt")),
            ModelDay(DateOnly.FromDateTime(DateTime.UtcNow)), Locks(2024, ("Проект/АР.rvt", Hour))
        ];

        (await SendServerAsync(agent, items)).ShouldBe(new IngestAnswer(8, 0));
        (await SendServerAsync(agent, items)).ShouldBe(new IngestAnswer(7, 1)); // операция уже была

        var server = (await RowsAsync<RsServer>()).ShouldHaveSingleItem();
        server.Years.ShouldBe([2024]);
        server.AgentVersion.ShouldBe("3.9.0");
        server.LastSeenAt.ShouldNotBeNull();
        server.DisksJson.ShouldContain("freeBytes");
        (await RowsAsync<RsMinute>()).Count.ShouldBe(2);
        (await RowsAsync<RsMinute>()).Single(m => m.Year == 2024).Calls.ShouldBe(100);
        (await RowsAsync<RsHour>()).Single(m => m.Year == 2024).Calls.ShouldBe(100);
        (await RowsAsync<RsOperation>()).ShouldHaveSingleItem().MachineKey.ShouldBe("ws-01");
        (await RowsAsync<RsError>()).ShouldHaveSingleItem().Count.ShouldBe(3);
        (await RowsAsync<RsModelRow>()).ShouldHaveSingleItem().PathKey.ShouldBe("проект/ар.rvt");
        (await RowsAsync<RsModelDay>()).ShouldHaveSingleItem().Authors.ShouldBe(["ivanov", "petrova"]);
        (await RowsAsync<RsLock>()).ShouldHaveSingleItem().Path.ShouldBe("Проект/АР.rvt");
    }

    [Test]
    public async Task Hour_IsRollupOfMinutes()
    {
        var agent = await ConnectAsync();
        await SendServerAsync(agent, Load(Hour, 10, 2), Load(Hour.AddMinutes(1), 30, 6, cpuMax: 90), Calls(Hour, calls: 100, people: 5));
        await SendServerAsync(agent, Calls(Hour.AddMinutes(1), calls: 50, people: 9), Load(Hour.AddHours(1), 99));

        var hours = await RowsAsync<RsHour>();
        var load = hours.Single(h => h.Year == 0 && h.At == Hour);
        load.Cpu!.Value.ShouldBe(20, 0.01);
        load.CpuMax!.Value.ShouldBe(90, 0.01);
        load.DiskLatencyMs!.Value.ShouldBe(4, 0.01);
        var calls = hours.Single(h => h.Year == 2024);
        calls.Calls.ShouldBe(150);
        calls.People.ShouldBe(9);
        JsonNode.Parse(calls.KindsJson!)!["DownloadFile"]!["n"]!.GetValue<int>().ShouldBe(150);
    }

    /// <summary>После перезапуска агент перечитывает конец лога и может прислать начало минуты без уже учтённого.</summary>
    [Test]
    public async Task Calls_PartialRepeat_DoesNotDecrease()
    {
        var agent = await ConnectAsync();
        await SendServerAsync(agent, Calls(Hour, calls: 100, people: 5));
        await SendServerAsync(agent, Calls(Hour, calls: 40, people: 2));

        var minute = (await RowsAsync<RsMinute>()).ShouldHaveSingleItem();
        minute.Calls.ShouldBe(100);
        minute.People.ShouldBe(5);
        JsonNode.Parse(minute.KindsJson!)!["DownloadFile"]!["n"]!.GetValue<int>().ShouldBe(100);
    }

    [Test]
    public async Task UnknownFutureOldAndBroken_Skipped_RestStored()
    {
        var agent = await ConnectAsync();
        var broken = ServerOperation(Hour, 10);
        broken["modelGuid"] = "не guid";

        var answer = await SendServerAsync(agent, new JsonObject { ["type"] = "new-kind" }, Load(DateTimeOffset.UtcNow.AddHours(2)), Load(DateTimeOffset.UtcNow.AddDays(-31)),
            broken, ServerOperation(Hour, -5), Load(Hour));

        answer.ShouldBe(new IngestAnswer(1, 5));
        (await RowsAsync<RsMinute>()).ShouldHaveSingleItem();
    }

    /// <summary>Нулевой символ PostgreSQL не принимает: из-за него пачка падала бы целиком и агент слал бы её вечно.</summary>
    [Test]
    public async Task ZeroCharacter_DoesNotBreakBatch()
    {
        var agent = await ConnectAsync();
        var error = Error(Hour);
        error["text"] = "до\0после";
        (await SendServerAsync(agent, error)).Accepted.ShouldBe(1);
        (await RowsAsync<RsError>()).Single().Text.ShouldBe("допосле");
    }

    [Test]
    public async Task Models_MissingInCompleteList_Deleted_MovedKeepsOneRow()
    {
        var agent = await ConnectAsync();
        await SendServerAsync(agent, Models(true, (Model1, "А/1.rvt"), (Model2, "А/2.rvt")));
        await SendServerAsync(agent, Models(false, (Model1, "Б/1.rvt")));
        (await RowsAsync<RsModelRow>()).ShouldAllBe(m => m.DeletedAt == null);

        await SendServerAsync(agent, Models(true, (Model1, "Б/1.rvt")));
        var models = await RowsAsync<RsModelRow>();
        models.Count.ShouldBe(2);
        models.Single(m => m.Guid == Model1).Path.ShouldBe("Б/1.rvt");
        models.Single(m => m.Guid == Model2).DeletedAt.ShouldNotBeNull();

        await SendServerAsync(agent, Models(true, (Model1, "Б/1.rvt"), (Model2, "А/2.rvt")));
        (await RowsAsync<RsModelRow>()).ShouldAllBe(m => m.DeletedAt == null);
    }

    [Test]
    public async Task Locks_ReplaceOnlyOwnYear()
    {
        var agent = await ConnectAsync();
        await SendServerAsync(agent, Locks(2022, ("А.rvt", Hour)), Locks(2024, ("Б.rvt", Hour), ("В.rvt", Hour)));
        await SendServerAsync(agent, Locks(2024));

        (await RowsAsync<RsLock>()).ShouldHaveSingleItem().Year.ShouldBe(2022);
    }

    [Test]
    public async Task Cleaner_Minutes30Days_RestByRetention()
    {
        var agent = await ConnectAsync();
        await SendServerAsync(agent, Load(Hour), ServerOperation(Hour, 10), ServerOperation(Hour, 10));
        await DbAsync(async db =>
        {
            var month = DateTimeOffset.UtcNow.AddDays(-31);
            await db.Set<RsMinute>().ExecuteUpdateAsync(m => m.SetProperty(x => x.At, month));
            await db.Set<RsHour>().ExecuteUpdateAsync(m => m.SetProperty(x => x.At, month));
            var first = await db.Set<RsOperation>().Select(o => o.Id).FirstAsync();
            await db.Set<RsOperation>().Where(o => o.Id == first).ExecuteUpdateAsync(o => o.SetProperty(x => x.StartedAt, DateTimeOffset.UtcNow.AddMonths(-14)));
        });

        await Server.Services.GetRequiredService<UsageCleaner>().CleanAsync(CancellationToken.None);

        (await RowsAsync<RsMinute>()).ShouldBeEmpty();
        (await RowsAsync<RsHour>()).Count.ShouldBe(1);
        (await RowsAsync<RsOperation>()).Count.ShouldBe(1);
    }
}
