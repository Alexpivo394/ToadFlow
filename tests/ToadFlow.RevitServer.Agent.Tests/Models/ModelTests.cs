using System.Text.Json;
using System.Text.Json.Nodes;
using Shouldly;
using ToadFlow.RevitServer.Agent.Log;
using ToadFlow.RevitServer.Agent.Models;

namespace ToadFlow.RevitServer.Agent.Tests.Models;

public class ModelTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid One = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Two = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private readonly TempFolder _temp = new();
    private readonly FakeRest _rest = new();
    private readonly List<JsonObject> _items = [];

    public void Dispose() => _temp.Dispose();

    private string Model(string path) => _temp.Folder($@"Root\{path}\Data");

    private ModelCollector Collector() => new(2024, Path.Combine(_temp.Path, "Root"), _rest.Client, Path.Combine(_temp.Path, "models.json"), _items.AddRange,
        TimeZoneInfo.CreateCustomTimeZone("t", TimeSpan.FromHours(3), "t", "t"));

    private JsonObject List => _items.Last(i => i["type"]!.ToString() == "models");

    [Test]
    public void Walk_FindsModels_WithoutOpeningFiles()
    {
        Model(@"Проект\АР.rvt");
        Model("КР.RVT");
        var file = _temp.File(@"Root\Проект\АР.rvt\Data\elements.dat", "x");
        // Файл занят монопольно: открой его обход — был бы сбой
        using var busy = new FileStream(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        var tree = ModelWalker.Walk(Path.Combine(_temp.Path, "Root"));
        tree.Complete.ShouldBeTrue();
        tree.Models.Select(m => m.Path).ShouldBe(["Проект/АР.rvt", "КР.RVT"], ignoreOrder: true);
        ModelWalker.Walk(Path.Combine(_temp.Path, "нет")).Complete.ShouldBeFalse();
    }

    [Test]
    public async Task FirstRun_HistoryByServerDays_ThenOnlyChanged()
    {
        var data = Model(@"Проект\АР.rvt");
        Model("КР.rvt");
        _rest.Model("Проект/АР.rvt", One, (Now.AddDays(-500), 10, "old"), (Now.AddDays(-2), 100, "ivanov"), (Now.AddDays(-2).AddHours(1), 120, "petrova"),
            (Now.AddDays(-1).AddHours(10), 150, "ivanov")); // 22:00 UTC — по времени сервера уже 24-е
        _rest.Model("КР.rvt", Two, (Now.AddDays(-3), 50, "kim"));

        var collector = Collector();
        await collector.CollectAsync(Now, default);

        var days = _items.Where(i => i["type"]!.ToString() == "modelDay" && (Guid)i["guid"]! == One).ToList();
        days.Select(d => d["day"]!.ToString()).ShouldBe(["2026-12-22", "2026-12-24"]);
        ((int)days[0]["versions"]!).ShouldBe(2);
        ((long)days[0]["sizeBytes"]!).ShouldBe(125);
        days[0]["authors"]!.AsArray().Select(a => a!.ToString()).ShouldBe(["ivanov", "petrova"]);
        ((bool)List["complete"]!).ShouldBeTrue();
        List["models"]!.AsArray().Count.ShouldBe(2);
        collector.Paths[One].ShouldBe("Проект/АР.rvt");
        collector.Status.Ok.ShouldBeTrue();

        // Перезапуск: неизменённые модели не спрашиваются
        _rest.Asked.Clear();
        _items.Clear();
        Directory.SetLastWriteTimeUtc(data, DateTime.UtcNow.AddMinutes(1));
        await Collector().CollectAsync(Now, default);
        _rest.Asked.ShouldBe(["Проект/АР.rvt/modelinfo", "Проект/АР.rvt/history"]);
        _items.Where(i => i["type"]!.ToString() == "modelDay").Select(d => d["day"]!.ToString()).ShouldBe(["2026-12-24"]);
        _rest.Violations.ShouldBeEmpty();
    }

    [Test]
    public async Task ModelDeleted_And_Moved()
    {
        Model("А.rvt");
        Model("Б.rvt");
        _rest.Model("А.rvt", One, (Now, 1, "a"));
        _rest.Model("Б.rvt", Two, (Now, 1, "a"));
        var collector = Collector();
        await collector.CollectAsync(Now, default);

        Directory.Delete(Path.Combine(_temp.Path, @"Root\А.rvt"), true);
        Directory.CreateDirectory(Path.Combine(_temp.Path, @"Root\Архив"));
        Directory.Move(Path.Combine(_temp.Path, @"Root\Б.rvt"), Path.Combine(_temp.Path, @"Root\Архив\Б.rvt"));
        _rest.Model("Архив/Б.rvt", Two, (Now, 1, "a"));
        await collector.CollectAsync(Now, default);

        ((bool)List["complete"]!).ShouldBeTrue();
        List["models"]!.AsArray().ShouldHaveSingleItem()!["path"]!.ToString().ShouldBe("Архив/Б.rvt");
    }

    /// <summary>REST лежит: модели не «удаляются», а сборщик говорит, что с ним.</summary>
    [Test]
    public async Task RestDown_ListIncomplete_StatusSaysWhy()
    {
        for (var i = 0; i < 10; i++) Model($"{i}.rvt");
        _rest.Down = true;
        var collector = Collector();
        await collector.CollectAsync(Now, default);
        ((bool)List["complete"]!).ShouldBeFalse();
        collector.Status.Ok.ShouldBeFalse();
        collector.Status.Message!.ShouldContain("соединение отклонено");
    }

    [Test]
    public async Task Locks_ActiveEvery5Minutes_AllEveryHour()
    {
        foreach (var (name, guid) in new[] { ("А.rvt", One), ("Б.rvt", Two) }) _rest.Model(name, guid, (Now, 1, "a"));
        var activity = new ModelActivity();
        var collector = new LockCollector(2024, _rest.Client, activity, () => new Dictionary<Guid, string> { [One] = "А.rvt", [Two] = "Б.rvt" }, _items.AddRange);

        // Забытая блокировка на модели, с которой никто не работает
        _rest.Lock("Б.rvt", Now.AddHours(-20));
        await collector.CollectAsync(Now, default);
        var found = _items[^1]["locks"]!.AsArray().ShouldHaveSingleItem()!;
        found["path"]!.ToString().ShouldBe("Б.rvt");
        ((Guid)found["guid"]!).ShouldBe(Two);
        ((DateTimeOffset)found["since"]!).ShouldBe(Now.AddHours(-20));
        ((int)found["options"]!).ShouldBe(131);
        ((int)found["lockType"]!).ShouldBe(0);

        // Дальше — только активные и уже заблокированные
        _rest.Asked.Clear();
        activity.Touch(One, Now.AddMinutes(5).LocalDateTime);
        await collector.CollectAsync(Now.AddMinutes(5), default);
        _rest.Asked.ShouldBe(["descendent/locks", "А.rvt/directoryinfo", "Б.rvt/directoryinfo"], ignoreOrder: true);

        _rest.Asked.Clear();
        _rest.Lock("Б.rvt", null);
        await collector.CollectAsync(Now.AddMinutes(30), default);
        _rest.Asked.ShouldBe(["descendent/locks", "Б.rvt/directoryinfo"], ignoreOrder: true);
        _items[^1]["locks"]!.AsArray().ShouldBeEmpty();
        _rest.Violations.ShouldBeEmpty();
    }

    /// <summary>Незавершённая операция и блокировка из админки — разные вещи: одна другую не означает.</summary>
    [Test]
    public async Task AdminLocks_SeparateFromOperations()
    {
        foreach (var (name, guid) in new[] { ("Проект/А.rvt", One), ("Б.rvt", Two) }) _rest.Model(name, guid, (Now, 1, "a"));
        var collector = new LockCollector(2024, _rest.Client, new ModelActivity(), () => new Dictionary<Guid, string> { [One] = "Проект/А.rvt", [Two] = "Б.rvt" }, _items.AddRange);

        _rest.Lock("Б.rvt", Now.AddHours(-6));
        _rest.AdminLock("Проект/А.rvt");
        await collector.CollectAsync(Now, default);
        _items[^1]["locks"]!.AsArray().ShouldHaveSingleItem()!["path"]!.ToString().ShouldBe("Б.rvt");
        _items[^1]["adminLocks"]!.AsArray().Select(l => l!.ToString()).ShouldBe(["Проект/А.rvt"]);

        // Не ответили про админку — операции уходят, а о блокировках админки молчим: «нет» было бы неправдой
        _rest.Answers.Remove("descendent/locks");
        await collector.CollectAsync(Now.AddMinutes(5), default);
        _items[^1]["locks"]!.AsArray().Count.ShouldBe(1);
        _items[^1].ContainsKey("adminLocks").ShouldBeFalse();
        collector.Status.Ok.ShouldBeFalse();
        _rest.Violations.ShouldBeEmpty();
    }

    [Test]
    public async Task Locks_RestDown_NothingSent()
    {
        _rest.Down = true;
        var paths = Enumerable.Range(0, 5).ToDictionary(_ => Guid.NewGuid(), i => $"{i}.rvt");
        var collector = new LockCollector(2024, _rest.Client, new ModelActivity(), () => paths, _items.AddRange);
        await collector.CollectAsync(Now, default);
        _items.ShouldBeEmpty();
        collector.Status.Ok.ShouldBeFalse();
    }

    [Test]
    public async Task Rest_ParallelCallers_GoOneByOne()
    {
        _rest.Model("А.rvt", One, (Now, 1, "a"));
        var client = _rest.Client;
        await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => client.InfoAsync(2024, "А.rvt", default)));
        _rest.Violations.ShouldBeEmpty();
    }

    [Test]
    [Arguments("/Date(0)/", 0L)]
    [Arguments("/Date(1740038251000+0300)/", 1740038251000L)]
    [Arguments("/Date(-1000)/", -1000L)]
    [Arguments("2026-12-24", null)]
    [Arguments("/Date(99999999999999999)/", null)]
    public void WcfDate(string text, long? expected)
    {
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(new { d = text }));
        var actual = RestClient.Date(json.RootElement, "d")?.ToUnixTimeMilliseconds();
        actual.ShouldBe(expected);
    }
}
