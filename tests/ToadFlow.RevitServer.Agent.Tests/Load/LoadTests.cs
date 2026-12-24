using System.Text.Json.Nodes;
using Shouldly;
using ToadFlow.RevitServer.Agent.Load;

namespace ToadFlow.RevitServer.Agent.Tests.Load;

public class LoadTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 24, 12, 0, 0, TimeSpan.FromHours(3));

    private static DiskCounters Disk(uint time, uint transfers, int queue = 0) => new("D:", time, transfers, 10_000_000, queue, 100, 40);

    [Test]
    public void Latency_ThroughZero_And_Idle()
    {
        LoadMath.LatencyMs(Disk(0, 0), Disk(100_000, 5)).ShouldBe(2);
        // Счётчики перешли через 2³² между показаниями
        LoadMath.LatencyMs(Disk(uint.MaxValue - 49_999, uint.MaxValue - 1), Disk(50_000, 3)).ShouldBe(2);
        LoadMath.LatencyMs(Disk(5, 7), Disk(5, 7)).ShouldBe(0);
        LoadMath.LatencyMs(Disk(0, 0), Disk(1, 1) with { Frequency = 0 }).ShouldBeNull();
    }

    private sealed class Script(Func<DateTimeOffset, LoadSnapshot> read) : ILoadSource
    {
        public LoadSnapshot Read(DateTimeOffset at) => read(at);
    }

    /// <summary>Процессор занят на 100 % во второй десяток секунд и свободен в остальное время.</summary>
    private static LoadSnapshot Read(DateTimeOffset at)
    {
        var seconds = (uint)(at - Start).TotalSeconds;
        var busy = Math.Clamp((int)seconds - 10, 0, 10);
        return new LoadSnapshot(at, (ulong)(seconds - busy) * 100, seconds * 100UL, 8000, 1500 + (int)seconds, seconds * 1000, seconds * 2000,
            [Disk(seconds * 20_000, seconds, 1)]);
    }

    [Test]
    public void Minute_AverageAndPeak_WithoutHoles()
    {
        var collector = new LoadCollector(new Script(Read));
        var items = Enumerable.Range(0, 13).Select(i => collector.Sample(Start.AddSeconds(i * 10))).OfType<JsonObject>().ToList();

        items.Count.ShouldBe(2);
        var first = items[0];
        ((DateTimeOffset)first["at"]!).ShouldBe(Start);
        ((DateTimeOffset)first["at"]!).Offset.ShouldBe(TimeSpan.Zero);
        ((double)first["cpu"]!).ShouldBe(16.7);
        ((double)first["cpuMax"]!).ShouldBe(100);
        ((int)first["ramUsedMb"]!).ShouldBe(8000);
        ((long)first["netInBytes"]!).ShouldBe(1000);
        ((long)first["netOutBytes"]!).ShouldBe(2000);
        ((double)first["disks"]![0]!["latencyMs"]!).ShouldBe(2);
        ((long)first["disks"]![0]!["freeBytes"]!).ShouldBe(40);
        ((double)items[1]["cpuMax"]!).ShouldBe(0);
        ((DateTimeOffset)items[1]["at"]!).ShouldBe(Start.AddMinutes(1));
    }

    [Test]
    public void AfterSleep_NoAverageOverTheHole()
    {
        var collector = new LoadCollector(new Script(Read));
        collector.Sample(Start);
        collector.Sample(Start.AddSeconds(10));
        collector.Sample(Start.AddMinutes(30)).ShouldBeNull();
        ((DateTimeOffset)collector.Sample(Start.AddMinutes(31))!["at"]!).ShouldBe(Start.AddMinutes(30));
    }

    /// <summary>Настоящие показания этой машины: порядок величин, а не сами числа.</summary>
    [Test]
    public async Task RealMachine_PlausibleNumbers()
    {
        var source = new WindowsLoadSource();
        var from = source.Read(DateTimeOffset.UtcNow);
        await Task.Delay(300);
        var to = source.Read(DateTimeOffset.UtcNow);

        LoadMath.Cpu(from, to)!.Value.ShouldBeInRange(0, 100);
        to.RamUsedMb.ShouldBeInRange(100, WindowsLoadSource.RamMb());
        to.Disks.ShouldNotBeEmpty();
        to.Disks.ShouldAllBe(d => d.Frequency > 0 && d.TotalBytes > d.FreeBytes);
        LoadMath.LatencyMs(from.Disks[0], to.Disks[0])!.Value.ShouldBeInRange(0, 10_000);
    }
}
