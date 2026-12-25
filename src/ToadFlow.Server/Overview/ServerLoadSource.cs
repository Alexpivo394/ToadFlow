using System.Globalization;

namespace ToadFlow.Server.Overview;

/// <summary>Счётчик диска: байты и время работы (мс) — нарастающим итогом.</summary>
public sealed record DiskCounter(string Name, long ReadBytes, long WrittenBytes, long BusyMs);

/// <summary>Счётчик сетевой карты, байты нарастающим итогом.</summary>
public sealed record NetCounter(string Name, long ReceivedBytes, long SentBytes);

/// <summary>Показания машины в один момент; процессор, диски и сеть — нарастающим итогом.</summary>
/// <param name="Net">Физические сетевые карты; пусто — сеть машины не видна.</param>
public sealed record LoadCounters(
    DateTimeOffset At,
    long CpuIdle,
    long CpuTotal,
    int Cores,
    double Load1,
    long RamTotal,
    long RamUsed,
    long SwapTotal,
    long SwapUsed,
    IReadOnlyList<NetCounter> Net,
    IReadOnlyList<DiskCounter> Disks);

public interface IServerLoadSource
{
    /// <summary>Показания; null — эта система их не отдаёт (Windows разработчика).</summary>
    LoadCounters? Read(DateTimeOffset at);
}

/// <summary>
///     Счётчики Linux. <c>/proc</c> и диски в <c>/sys</c> контейнер видит от всей машины, а сетевые карты — только свои, поэтому
///     сеть читается из <c>/sys</c> хоста, подключённого в compose как <c>/host/sys</c>. Не подключён — сети нет: выдавать трафик
///     контейнера за сеть машины нельзя.
/// </summary>
public sealed class LinuxLoadSource(string proc, string sys, string? hostSys) : IServerLoadSource
{
    private const int SectorBytes = 512; // /proc/diskstats считает в секторах по 512 байт при любом размере сектора диска

    public static LinuxLoadSource OfMachine()
    {
        const string host = "/host/sys";
        var inContainer = Environment.GetEnvironmentVariable("DOTNET_RUNNING_IN_CONTAINER") == "true";
        return new LinuxLoadSource("/proc", "/sys", Directory.Exists(host) ? host : inContainer ? null : "/sys");
    }

    public LoadCounters? Read(DateTimeOffset at)
    {
        var stat = Path.Combine(proc, "stat");
        if (!File.Exists(stat)) return null;

        var lines = File.ReadAllLines(stat);
        // user nice system idle iowait irq softirq steal; гостевое время уже входит в user.
        var cpu = Fields(lines[0]).Skip(1).Take(8).Select(Number).ToArray();
        var memory = File.ReadLines(Path.Combine(proc, "meminfo")).Select(Fields).Where(f => f.Length > 1)
            .ToDictionary(f => f[0].TrimEnd(':'), f => Number(f[1]) * 1024);
        var load = double.Parse(Fields(File.ReadAllText(Path.Combine(proc, "loadavg")))[0], CultureInfo.InvariantCulture);
        return new LoadCounters(at, cpu[3] + cpu[4], cpu.Sum(), lines.Count(l => l.StartsWith("cpu") && l.Length > 3 && char.IsAsciiDigit(l[3])), load,
            memory["MemTotal"], memory["MemTotal"] - memory["MemAvailable"], memory["SwapTotal"], memory["SwapTotal"] - memory["SwapFree"],
            Net(), Disks());
    }

    /// <summary>Только настоящие диски (есть <c>device</c>): разделы и LVM повторяют те же байты.</summary>
    private List<DiskCounter> Disks() => File.ReadLines(Path.Combine(proc, "diskstats")).Select(Fields)
        .Where(f => f.Length > 12 && Directory.Exists(Path.Combine(sys, "block", f[2], "device")))
        .Select(f => new DiskCounter(f[2], Number(f[5]) * SectorBytes, Number(f[9]) * SectorBytes, Number(f[12])))
        .ToList();

    /// <summary>Только настоящие карты (есть <c>device</c>): мосты и veth Docker повторяют тот же трафик.</summary>
    private List<NetCounter> Net()
    {
        if (hostSys is null || Path.Combine(hostSys, "class", "net") is var root && !Directory.Exists(root)) return [];
        return Directory.EnumerateDirectories(root).Where(card => Directory.Exists(Path.Combine(card, "device")))
            .Select(card => new NetCounter(Path.GetFileName(card), Statistic(card, "rx_bytes"), Statistic(card, "tx_bytes")))
            .ToList();
    }

    private static long Statistic(string card, string name) => Number(File.ReadAllText(Path.Combine(card, "statistics", name)).Trim());

    private static string[] Fields(string line) => line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);

    private static long Number(string text) => long.Parse(text, CultureInfo.InvariantCulture);
}
