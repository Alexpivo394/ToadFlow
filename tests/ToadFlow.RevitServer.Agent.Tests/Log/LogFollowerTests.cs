using System.Text;
using System.Text.Json.Nodes;
using Shouldly;
using ToadFlow.RevitServer.Agent.Log;

namespace ToadFlow.RevitServer.Agent.Tests.Log;

public class LogFollowerTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("toadflow-rs-").FullName;
    private readonly List<string> _read = [];

    private string Path1 => Path.Combine(_folder, "ModelService.log");

    public void Dispose() => Directory.Delete(_folder, true);

    private void Append(string text)
    {
        using var stream = new FileStream(Path1, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
        stream.Write(Encoding.UTF8.GetBytes(text));
    }

    private void Rotate(int number) => File.Move(Path1, $"{Path1}.{number}");

    private LogStep Read(LogFollower follower, LogPlace? saved = null, int maxBytes = 1 << 20) => follower.Read(saved, (_, line) => _read.Add(new string(line)), maxBytes);

    [Test]
    public void FirstRun_StartsFromEnd_HalfLinesWaitForTheirEnd()
    {
        Append("старая\r\nполов");
        using var follower = new LogFollower(Path1);
        Read(follower).AtEnd.ShouldBeTrue();
        _read.ShouldBeEmpty();

        Append("ина\r\nвтор");
        Read(follower);
        // Разрыв посреди символа UTF-8
        var bytes = Encoding.UTF8.GetBytes("ая ёж\r\n");
        using (var stream = new FileStream(Path1, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) stream.Write(bytes.AsSpan(0, 1));
        Read(follower);
        using (var stream = new FileStream(Path1, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) stream.Write(bytes.AsSpan(1));
        Read(follower);

        _read.ShouldBe(["половина", "вторая ёж"]);
    }

    /// <summary>Сервер переименовывает лог, пока служба держит его открытым: это должно получаться, а строки — не теряться.</summary>
    [Test]
    public void Rotation_WhileOpen_Allowed_NothingLost()
    {
        Append("0\n");
        using var follower = new LogFollower(Path1);
        Read(follower);
        Append("1\n");
        Read(follower);
        Append("2\n");
        Rotate(5);
        Append("3\n");
        Rotate(6);
        Append("4\n");

        Read(follower).Gap.ShouldBeNull();
        _read.ShouldBe(["1", "2", "3", "4"]);
        File.Delete(Path1 + ".5");
        File.Delete(Path1 + ".6");
    }

    [Test]
    public void TwoRotations_WhileStopped_ContinuesFromSavedPlace()
    {
        Append("0\n");
        LogPlace place;
        using (var follower = new LogFollower(Path1))
        {
            Read(follower);
            Append("1\n");
            Read(follower);
            place = follower.PlaceOf(follower.Position)!;
        }

        Append("2\n");
        Rotate(9);
        Append("3\n");
        Rotate(10); // «10» новее «9», хотя по алфавиту раньше
        Append("4\n");

        using var next = new LogFollower(Path1);
        Read(next, place).Gap.ShouldBeNull();
        _read.ShouldBe(["1", "2", "3", "4"]);
    }

    [Test]
    public void TooFarBehind_JumpsToEnd_WithGap()
    {
        Append("0\n");
        LogPlace place;
        using (var follower = new LogFollower(Path1))
        {
            Read(follower);
            place = follower.PlaceOf(follower.Position)!;
        }

        Append(new string('x', 3000) + "\n");
        using var next = new LogFollower(Path1, 1000);
        Read(next, place).Gap.ShouldNotBeNull();
        _read.ShouldBeEmpty();
        Append("1\n");
        Read(next).Gap.ShouldBeNull();
        _read.ShouldBe(["1"]);
    }

    [Test]
    public void SavedFileDeleted_Gap_And_Truncated_Gap()
    {
        Append("0\n1\n2\n");
        using var follower = new LogFollower(Path1);
        Read(follower, new LogPlace("нет-такого", 5)).Gap.ShouldNotBeNull();
        using (new FileStream(Path1, FileMode.Truncate, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) { }
        Read(follower).Gap.ShouldNotBeNull();
        Append("3\n");
        Read(follower);
        _read.ShouldBe(["3"]);
    }

    [Test]
    public void NoFile_ThenAppears()
    {
        using var follower = new LogFollower(Path1);
        Read(follower).Missing.ShouldBeTrue();
        Append("0\n");
        Read(follower).Missing.ShouldBeFalse();
    }

    [Test]
    public void BigBacklog_ReadInParts()
    {
        Append("0\n");
        using var follower = new LogFollower(Path1);
        Read(follower);
        var lines = Enumerable.Range(0, 60_000).Select(i => $"строка номер {i}").ToList();
        Append(string.Concat(lines.Select(l => l + "\n")));
        var steps = 1;
        while (!Read(follower, maxBytes: 300_000).AtEnd) steps++;
        steps.ShouldBeGreaterThan(2);
        _read.ShouldBe(lines);
    }

    // Сборщик целиком

    private readonly List<JsonObject> _items = [];

    private LogCollector Collector() => new(Path1, 2024, "SRV-01", Path.Combine(_folder, "state.json"), _items.AddRange);

    private List<Guid> Operations => _items.Where(i => i["type"]!.ToString() == "operation").Select(i => (Guid)i["id"]!).ToList();

    /// <summary>Лог дописывается кусками, дважды сменяется и служба дважды перезапускается: операции те же, ни одной лишней.</summary>
    [Test]
    public void Collector_RotationAndRestarts_EveryOperationOnce()
    {
        Append("\r\n");
        var log = new SyntheticLog();
        for (var i = 0; i < 30; i++) log.Sync(i * 25, "WS-01").Sync(i * 25 + 3, "WS-02", "petrova");
        var lines = log.Lines.ToList();
        var now = SyntheticLog.Start;

        var collector = Collector();
        collector.Step(now);
        foreach (var (part, index) in lines.Chunk(47).Select((p, i) => (p, i)))
        {
            Append(string.Concat(part.Select(l => l + "\r\n")));
            if (index % 2 == 0) collector.Step(now);
            if (index is 4 or 9) Rotate(700 + index);
            if (index is 6 or 9 or 12)
            {
                collector.Dispose();
                collector = Collector();
            }
        }

        collector.Step(now);
        collector.Step(now.AddHours(1));
        collector.Dispose();

        Operations.Distinct().Count().ShouldBe(60);
        _items.ShouldNotContain(i => i["type"]!.ToString() == "error");
    }

    [Test]
    public void Collector_ForeignFormat_SaysSo_ThenRecovers()
    {
        Append("\n");
        using var collector = Collector();
        collector.Step(SyntheticLog.Start);
        collector.Status.Ok.ShouldBeTrue();

        Append(string.Concat(Enumerable.Repeat("{\"time\":\"2027\",\"message\":\"x\"}\n", 300)));
        collector.Step(SyntheticLog.Start);
        collector.Status.ShouldBe(new CollectorStatus("log", 2024, false, "формат лога не распознан"));
        _items.ShouldBeEmpty();

        Append(new SyntheticLog().Sync(0).Text);
        collector.Step(SyntheticLog.Start.AddHours(1));
        collector.Status.Ok.ShouldBeTrue();
        Operations.Count.ShouldBe(1);
    }

    [Test]
    public void Collector_NoLog_NotFound()
    {
        using var collector = Collector();
        collector.Step(SyntheticLog.Start);
        collector.Status.Message.ShouldBe("лог не найден");
    }

    [Test]
    public void Collector_LostPlace_SendsGap()
    {
        File.WriteAllText(Path.Combine(_folder, "state.json"), """{"place":{"fileId":"нет","offset":5},"closed":[]}""");
        Append("\n");
        using var collector = Collector();
        collector.Step(SyntheticLog.Start);
        _items.ShouldHaveSingleItem()["kind"]!.ToString().ShouldBe("LogGap");
    }
}
