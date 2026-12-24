using System.Text.Json.Nodes;
using Shouldly;
using ToadFlow.RevitServer.Agent.Log;
using static ToadFlow.RevitServer.Agent.Tests.Log.SyntheticLog;

namespace ToadFlow.RevitServer.Agent.Tests.Log;

public class LogAggregatorTests
{
    private static readonly TimeZoneInfo Zone = TimeZoneInfo.CreateCustomTimeZone("t", TimeSpan.FromHours(3), "t", "t");

    private sealed class Reader
    {
        public CallTracker Tracker { get; } = new();
        public LogAggregator Aggregator { get; } = new(2024, "SRV-01", "ModelService", Zone);
        public List<JsonObject> Items { get; } = [];
        private DateTime _now;

        /// <summary>Читает строки с места <paramref name="from" />; место — номер строки.</summary>
        public Reader Read(IReadOnlyList<string> lines, int from = 0, int? to = null)
        {
            for (var i = from; i < (to ?? lines.Count); i++)
            {
                LogLine.TryParse(lines[i], out var line).ShouldBeTrue(lines[i]);
                if (Tracker.Add(new LogPosition(1, i), line, out var error) is { } call) Aggregator.Add(call);
                if (error is not null) Aggregator.Add(error);
                _now = line.At;
                Aggregator.Advance(_now, Tracker.Open);
            }

            Items.AddRange(Aggregator.TakeItems());
            return this;
        }

        public Reader Finish()
        {
            Aggregator.Advance(_now.AddMinutes(5), Tracker.Open);
            Items.AddRange(Aggregator.TakeItems());
            return this;
        }
    }

    private static List<JsonObject> Read(SyntheticLog log) => new Reader().Read(log.Lines.ToList()).Finish().Items;

    private static List<JsonObject> Operations(SyntheticLog log) => Read(log).Where(i => (string)i["type"]! == "operation").ToList();

    private static double Seconds(JsonObject operation) => ((DateTimeOffset)operation["endedAt"]! - (DateTimeOffset)operation["startedAt"]!).TotalSeconds;

    [Test]
    public void Sync_FromReadToRelinquish_TimeInUtc()
    {
        var sync = Operations(new SyntheticLog().Sync(0).Call(40, 1, "BeginReadData", "WS-02")).ShouldHaveSingleItem();

        sync["kind"]!.ToString().ShouldBe("Sync");
        sync["outcome"]!.ToString().ShouldBe("Succeeded");
        Seconds(sync).ShouldBe(20);
        ((long)sync["serverMs"]!).ShouldBe(6000);
        ((int)sync["calls"]!).ShouldBe(5);
        sync["user"]!.ToString().ShouldBe("ivanov");
        sync["machine"]!.ToString().ShouldBe("WS-01");
        ((Guid)sync["modelGuid"]!).ShouldBe(Model);
        ((DateTimeOffset)sync["startedAt"]!).ShouldBe(new DateTimeOffset(2026, 12, 24, 9, 0, 0, TimeSpan.Zero));
    }

    [Test]
    public void TwoSyncsInARow_TwoOperations() => Operations(new SyntheticLog().Sync(0).Sync(25)).Count.ShouldBe(2);

    [Test]
    [Arguments(59, 1)]
    [Arguments(62, 2)]
    public void Pause_60Seconds_ClosesOperation(int pause, int expected)
    {
        var log = new SyntheticLog().Call(0, 8, "BeginReadData").Call(8 + pause, 8, "BeginReadData");
        Operations(log).Count(o => o["kind"]!.ToString() == "Reload").ShouldBe(expected);
    }

    /// <summary>Опрос прав Revit шлёт всё время, пока модель открыта: он не склеивает две операции в одну.</summary>
    [Test]
    public void BackgroundPolling_DoesNotExtendOperation()
    {
        var log = new SyntheticLog().Call(0, 8, "BeginReadData");
        for (var at = 10; at < 200; at += 10) log.Call(at, 0.1, "readAllPermissionsUpdates_Stream");
        Seconds(Operations(log).Single(o => o["kind"]!.ToString() == "Reload")).ShouldBe(8);
    }

    [Test]
    public void Redo_NullWrite_NamesWhoCommitted()
    {
        var log = new SyntheticLog()
            .Call(0, 1, "BeginReadData")
            .Call(3, 1, "BeginWriteData", "WS-02", "petrova").Call(6, 1, "CommitWriteData", "WS-02", "petrova").Call(8, 1, "RelinquishPermissions", "WS-02", "petrova")
            .Call(9, 1, "BeginWriteData", result: "ModelDataAccessToken ReturnValue = null", exception: "ModelHasNewVersionException, Exception of type 'X' was thrown.")
            .Call(20, 1, "BeginReadData").Call(25, 1, "BeginWriteData").Call(30, 1, "CommitWriteData").Call(32, 1, "RelinquishPermissions");

        var sync = Operations(log).Single(o => o["machine"]!.ToString() == "WS-01");
        ((int)sync["redos"]!).ShouldBe(1);
        ((long)sync["redoMs"]!).ShouldBe(10_000);
        sync["redoUser"]!.ToString().ShouldBe("petrova");
        sync["redoMachine"]!.ToString().ShouldBe("WS-02");
        sync["outcome"]!.ToString().ShouldBe("Succeeded");
        ((int)Operations(log).Single(o => o["machine"]!.ToString() == "WS-02")["redos"]!).ShouldBe(0);
    }

    [Test]
    public void WriteWithoutCommit_Abandoned()
    {
        var sync = Operations(new SyntheticLog().Call(0, 1, "BeginReadData").Call(5, 2, "BeginWriteData").Call(8, 1, "AbortWriteData")).ShouldHaveSingleItem();
        sync["outcome"]!.ToString().ShouldBe("Abandoned");
        ((int)sync["redos"]!).ShouldBe(1);
        sync["redoUser"].ShouldBeNull();
    }

    [Test]
    [Arguments(4, 0)]
    [Arguments(6, 1)]
    public void Download_ShorterThan5Seconds_NotStored(int seconds, int expected)
    {
        var log = new SyntheticLog().Call(0, 1, "GetSize");
        for (var at = 1; at < seconds; at++) log.Call(at, 1, "DownloadFile");
        var operations = Operations(log);
        operations.Count.ShouldBe(expected);
        operations.ShouldAllBe(o => o["kind"]!.ToString() == "Download");
    }

    [Test]
    public void DownloadThenRead_TwoOperations()
    {
        var log = new SyntheticLog();
        for (var at = 0; at < 10; at++) log.Call(at, 1, "DownloadFile");
        log.Call(12, 4, "BeginReadData").Call(16, 4, "ReadData");
        Operations(log).Select(o => o["kind"]!.ToString()).ShouldBe(["Download", "Reload"]);
    }

    [Test]
    [Arguments(5.0, 0)]
    [Arguments(5.1, 1)]
    public void SlowCall_IsStall(double seconds, int expected)
    {
        var stalls = Operations(new SyntheticLog().Call(0, seconds, "readAllPermissionsUpdates_Stream"));
        stalls.Count.ShouldBe(expected);
        stalls.ShouldAllBe(o => o["kind"]!.ToString() == "Stall" && o["method"]!.ToString() == "readAllPermissionsUpdates_Stream");
    }

    /// <summary>Загрузка модели идёт минутами одним вызовом: операция ещё не закончена, хотя прошлый вызов был давно.</summary>
    [Test]
    public void LongCallInside_KeepsOperationOpen()
    {
        var log = new SyntheticLog().Call(0, 1, "BeginWriteData").Call(2, 300, "SynchronousUpload").Call(303, 1, "CommitWriteData").Call(305, 1, "RelinquishPermissions");
        for (var at = 10; at < 300; at += 10) log.Call(at, 0.1, "GetSize", "WS-02", model: Other);
        Seconds(Operations(log).ShouldHaveSingleItem()).ShouldBe(306);
    }

    [Test]
    public void SingleUpload_IsUpload() =>
        Operations(new SyntheticLog().Call(0, 100, "SynchronousUpload")).ShouldHaveSingleItem()["kind"]!.ToString().ShouldBe("Upload");

    [Test]
    public void Minute_CountsCallsPeopleErrors_WithoutHostNode()
    {
        var log = new SyntheticLog().Line(0, 7, "BlockStart: ModelServiceImplementation.IsHostNode").Line(0, 7, "BlockEnd: ModelServiceImplementation.IsHostNode")
            .Call(1, 0.5, "DownloadFile", thread: 1).Call(1.2, 0.2, "GetSize", "WS-02", "petrova", Other, 2)
            .Call(2, 0.1, "LockData", exception: "DataStorageModelLockBusyException, ").Call(3, 0.1, "IdentifyModel", exception: "ModelMissingException, Model Проект/АР was not found")
            .Line(3.1, 9, "Exception: (FaultException`1, Model Проект/АР was not found) StackTrace: [   at X]", "ERROR");
        var items = Read(log);

        var minute = items.Single(i => i["type"]!.ToString() == "calls");
        ((int)minute["calls"]!).ShouldBe(4);
        ((int)minute["people"]!).ShouldBe(2);
        ((int)minute["models"]!).ShouldBe(2);
        ((int)minute["downloads"]!).ShouldBe(1);
        ((long)minute["maxCallMs"]!).ShouldBe(500);
        ((int)minute["lockBusy"]!).ShouldBe(1);
        ((long)minute["kinds"]!["DownloadFile"]!["ms"]!).ShouldBe(500);

        var errors = items.Where(i => i["type"]!.ToString() == "error").ToDictionary(i => i["kind"]!.ToString());
        errors.Keys.ShouldBe(["DataStorageModelLockBusyException", "ModelMissingException"], ignoreOrder: true);
        errors["ModelMissingException"]["text"]!.ToString().ShouldBe("Model Проект/АР was not found");
        errors["DataStorageModelLockBusyException"]["text"].ShouldBeNull();
    }

    /// <summary>
    ///     Перезапуск в любом месте лога: чтение продолжается с нужного места, и операций с их <c>id</c> столько же, сколько без перезапуска.
    ///     Проверяется каждая строка — граница, на которой ошибаются, заранее не видна.
    /// </summary>
    [Test]
    public void Restart_AtAnyLine_SameOperations_MinutesNotLess()
    {
        var log = new SyntheticLog().Sync(0).Sync(2, "WS-02", "petrova").Sync(24).Call(50, 70, "readAllPermissionsUpdates_Stream", "WS-03", "sidorov").Sync(60, "WS-02", "petrova", Other);
        for (var at = 0; at < 8; at++) log.Call(at + 0.5, 1, "DownloadFile", "WS-04", "kim");
        var lines = log.Lines.ToList();
        var whole = Ids(new Reader().Read(lines).Finish().Items);
        whole.Count.ShouldBe(6);

        for (var stop = 1; stop < lines.Count; stop++)
        {
            var first = new Reader().Read(lines, to: stop);
            var from = Resume(first, stop);
            var second = new Reader();
            second.Aggregator.Restore(first.Aggregator.Closed);
            second.Read(lines, from).Finish();
            Ids([.. first.Items, .. second.Items]).ShouldBe(whole, ignoreOrder: true, $"остановка на строке {stop}");
        }

        static HashSet<Guid> Ids(IEnumerable<JsonObject> items) => items.Where(i => i["type"]!.ToString() == "operation").Select(i => (Guid)i["id"]!).ToHashSet();

        static int Resume(Reader reader, int read)
        {
            var needed = reader.Tracker.Open.Select(c => c.Position).Concat(reader.Aggregator.Needed is { } p ? [p] : []).DefaultIfEmpty(new LogPosition(1, read)).Min();
            return (int)needed.Offset;
        }
    }

    [Test]
    [Arguments("")]
    [Arguments("мусор")]
    [Arguments("2026-12-24 12:00:00,000 INFO")]
    [Arguments("2026-12-24 12:00:00,000 INFO TID(x) LOGGER(A) MSG(B)")]
    [Arguments("24.12.2026 12:00:00 INFO TID(1) LOGGER(A) MSG(B)")]
    public void ForeignLine_NotParsed(string text) => LogLine.TryParse(text, out _).ShouldBeFalse();
}
