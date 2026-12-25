using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Server.Overview;
using ToadFlow.Server.Tests.Infrastructure;

namespace ToadFlow.Server.Tests;

/// <summary>Разбор счётчиков Linux: файлы — как на рабочем сервере.</summary>
public sealed class LinuxLoadSourceTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("toadflow-load").FullName;

    public LinuxLoadSourceTests()
    {
        Write("proc/stat", "cpu  4814343 9891 1308109 434897384 7984958 0 132098 0 500 0\ncpu0 1 0 0 0 0 0 0 0 0 0\ncpu1 1 0 0 0 0 0 0 0 0 0\nintr 5\n");
        Write("proc/meminfo", "MemTotal:       22719120 kB\nMemFree:         3882848 kB\nMemAvailable:   17535496 kB\nSwapTotal:       4006908 kB\nSwapFree:        3865368 kB\nHugePages_Total:       0\n");
        Write("proc/loadavg", "1.52 0.08 0.08 1/722 20738\n");
        Write("proc/diskstats", """
               7       0 loop0 11 0 28 0 0 0 0 0 0 1 0
               8       0 sda 7678299 5334754 1000 211705395 4086878 8620308 2000 395315489 0 42509851 622198642 2008 765 395253800 190
               8       3 sda3 7672497 5332548 976 211678005 4086782 8620285 352 395311236 0 44179496 606989431
             252       0 dm-0 13004590 0 976 297656200 12648492 0 352 2357020086 0 44728535 2654676528
            """);
        Directory.CreateDirectory(Path.Combine(_root, "sys/block/sda/device"));
        Directory.CreateDirectory(Path.Combine(_root, "sys/block/dm-0"));
        Write("host/class/net/eth0/statistics/rx_bytes", "44810277078\n");
        Write("host/class/net/eth0/statistics/tx_bytes", "22135084578\n");
        Directory.CreateDirectory(Path.Combine(_root, "host/class/net/eth0/device"));
        Write("host/class/net/docker0/statistics/rx_bytes", "1\n"); // мост: device нет
        Write("host/class/net/docker0/statistics/tx_bytes", "1\n");
    }

    public void Dispose() => Directory.Delete(_root, true);

    [Test]
    public void Read_RealFiles_WholeMachine()
    {
        var at = DateTimeOffset.UtcNow;
        var load = Source("host").Read(at)!;

        load.At.ShouldBe(at);
        load.CpuIdle.ShouldBe(434897384 + 7984958);
        load.CpuTotal.ShouldBe(4814343 + 9891 + 1308109 + 434897384 + 7984958 + 132098); // гостевое время второй раз не считаем
        (load.Cores, load.Load1).ShouldBe((2, 1.52));
        (load.RamTotal, load.RamUsed).ShouldBe((22719120L * 1024, (22719120L - 17535496) * 1024));
        (load.SwapTotal, load.SwapUsed).ShouldBe((4006908L * 1024, (4006908L - 3865368) * 1024));
        load.Disks.ShouldBe([new DiskCounter("sda", 1000 * 512, 2000 * 512, 42509851)]);
        load.Net.ShouldBe([new NetCounter("eth0", 44810277078, 22135084578)]);
    }

    [Test]
    public void Read_HostSysNotMounted_NoNetworkRestAlive()
    {
        foreach (var load in new[] { Source(null).Read(DateTimeOffset.UtcNow)!, Source("missing").Read(DateTimeOffset.UtcNow)! })
        {
            load.Net.ShouldBeEmpty();
            load.Disks.ShouldHaveSingleItem();
        }
    }

    [Test]
    public void Read_NoProc_Null() => new LinuxLoadSource(Path.Combine(_root, "none"), _root, null).Read(DateTimeOffset.UtcNow).ShouldBeNull();

    private LinuxLoadSource Source(string? host) =>
        new(Path.Combine(_root, "proc"), Path.Combine(_root, "sys"), host is null ? null : Path.Combine(_root, host));

    private void Write(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }
}

public class ServerLoadHistoryTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 25, 10, 0, 0, TimeSpan.Zero);

    [Test]
    public void Now_RatesBetweenTwoSamples()
    {
        var history = new ServerLoadHistory();
        history.Add(Counters(0));
        history.View(ServerLoadRange.Hour, Start).ShouldBeNull(); // одного показания мало

        history.Add(Counters(5) with
        {
            CpuIdle = 750, CpuTotal = 1000, Net = [new("eth0", 5000, 10_000)], Disks = [new("sda", 50_000, 500, 1000), new("sdb", 0, 0, 2500)]
        });

        var view = history.View(ServerLoadRange.Hour, Start.AddSeconds(5))!;
        view.Now.ShouldBe(new ServerLoadPoint(Start.AddSeconds(5), 25, 25, 400, 10, 1000, 2000, 10_000, 100, 50));
        (view.Cores, view.Load1, view.RamTotal, view.SwapTotal).ShouldBe((4, 0.5, 1000L, 100L));
        view.Points.ShouldBeEmpty(); // минута ещё идёт
    }

    [Test]
    public void CountersWentBack_NullNotGarbage()
    {
        var history = new ServerLoadHistory();
        history.Add(Counters(0) with { CpuIdle = 900, CpuTotal = 1000, Net = [new("eth0", 9000, 9000)], Disks = [new("sda", 9000, 9000, 9000)] });
        history.Add(Counters(5) with { CpuIdle = 800, CpuTotal = 1100 });

        var now = history.View(ServerLoadRange.Hour, Start.AddSeconds(5))!.Now;
        (now.Cpu, now.NetIn, now.NetOut, now.DiskRead, now.DiskWrite, now.DiskBusy).ShouldBe((null, null, null, null, null, null));
        now.RamUsed.ShouldBe(400);
    }

    [Test]
    public void NoNetwork_NullNotZero()
    {
        var history = new ServerLoadHistory();
        history.Add(Counters(0) with { Net = [] });
        history.Add(Counters(5) with { Net = [] });

        history.View(ServerLoadRange.Hour, Start.AddSeconds(5))!.Now.NetIn.ShouldBeNull();
    }

    [Test]
    public void SamplingStopped_NoStaleNumbers()
    {
        var history = new ServerLoadHistory();
        history.Add(Counters(0));
        history.Add(Counters(5));

        history.View(ServerLoadRange.Hour, Start.AddSeconds(35)).ShouldNotBeNull();
        history.View(ServerLoadRange.Hour, Start.AddSeconds(36)).ShouldBeNull();
    }

    [Test]
    public void Minutes_AverageAndPeak_HourByMinute_DayByFive_OldDropped()
    {
        var history = new ServerLoadHistory();
        long idle = 0, total = 0;
        const int minutes = 25 * 60;
        // Каждая минута: один замер из шести — 100 %, остальные — 40 %.
        for (var i = 0; i <= minutes * 6; i++)
        {
            total += 100;
            idle += i % 6 == 3 ? 0 : 60;
            history.Add(Counters(i * 10) with { CpuIdle = idle, CpuTotal = total });
        }

        var now = Start.AddMinutes(minutes);
        var hour = history.View(ServerLoadRange.Hour, now)!.Points;
        hour.Count.ShouldBe(60);
        (hour[^1].At, hour[^1].Cpu, hour[^1].CpuMax).ShouldBe((now.AddMinutes(-1), 50, 100));

        var day = history.View(ServerLoadRange.Day, now)!.Points;
        day.Count.ShouldBe(24 * 12);
        (day[0].At, day[^1].At, day[^1].Cpu, day[^1].CpuMax).ShouldBe((now.AddDays(-1), now.AddMinutes(-5), 50, 100));
    }

    private static LoadCounters Counters(int seconds) =>
        new(Start.AddSeconds(seconds), 0, 0, 4, 0.5, 1000, 400, 100, 10, [new("eth0", 0, 0)], [new("sda", 0, 0, 0), new("sdb", 0, 0, 0)]);
}

public class ServerLoadEndpointTests : ServerTest
{
    private readonly FakeTimeProvider _time = new(DateTimeOffset.UtcNow);

    public ServerLoadEndpointTests()
    {
        Time = _time;
        Services = s => s.AddSingleton<IServerLoadSource>(new NoSource());
    }

    [Test]
    public async Task Load_NoContentUntilSampled_ThenNumbers()
    {
        var viewer = await ClientAsync(UserRole.Viewer);
        (await viewer.GetAsync("/api/overview/server-load")).StatusCode.ShouldBe(HttpStatusCode.NoContent);

        var history = Server.Services.GetRequiredService<ServerLoadHistory>();
        var now = _time.GetUtcNow();
        history.Add(new LoadCounters(now.AddSeconds(-5), 0, 0, 12, 0.1, 1000, 300, 0, 0, [], []));
        history.Add(new LoadCounters(now, 90, 100, 12, 0.1, 1000, 300, 0, 0, [], []));

        foreach (var range in new[] { "", "?range=hour", "?range=day" })
        {
            var view = await viewer.GetJsonAsync<ServerLoadView>("/api/overview/server-load" + range);
            (view.Cores, view.Now.Cpu, view.Now.NetIn).ShouldBe((12, 10, null));
        }

        (await viewer.GetAsync("/api/overview/server-load?range=year")).StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await (await ClientAsync(UserRole.Designer)).GetAsync("/api/overview/server-load")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
    }

    private sealed class NoSource : IServerLoadSource
    {
        public LoadCounters? Read(DateTimeOffset at) => null;
    }
}
