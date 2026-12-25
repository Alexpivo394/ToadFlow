namespace ToadFlow.Server.Overview;

/// <summary>Нагрузка за промежуток. Байты в секунду; null — показателя нет или счётчик обнулился.</summary>
/// <param name="Cpu">Средняя загрузка всех ядер, %.</param>
/// <param name="CpuMax">Самый высокий замер промежутка, %.</param>
/// <param name="DiskBusy">Доля времени, когда самый занятый диск работал, %.</param>
public sealed record ServerLoadPoint(
    DateTimeOffset At,
    double? Cpu,
    double? CpuMax,
    long RamUsed,
    long SwapUsed,
    long? NetIn,
    long? NetOut,
    long? DiskRead,
    long? DiskWrite,
    double? DiskBusy);

public sealed record ServerLoadView(int Cores, double Load1, long RamTotal, long SwapTotal, ServerLoadPoint Now, IReadOnlyList<ServerLoadPoint> Points);

public enum ServerLoadRange
{
    Hour,
    Day
}

/// <summary>Нагрузка машины сервера за сутки по минутам — в памяти: после перезапуска начинается заново.</summary>
public sealed class ServerLoadHistory
{
    /// <summary>Между замерами прошло больше — среднее по промежутку ничего не значит; столько же живёт последнее показание.</summary>
    public static readonly TimeSpan MaxGap = TimeSpan.FromSeconds(30);

    private static readonly TimeSpan Minute = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan Keep = TimeSpan.FromDays(1);

    private readonly Lock _lock = new();
    private readonly Queue<ServerLoadPoint> _minutes = [];
    private readonly List<ServerLoadPoint> _current = [];
    private LoadCounters? _last;
    private ServerLoadPoint? _now;

    public void Add(LoadCounters counters)
    {
        lock (_lock)
        {
            var before = _last;
            _last = counters;
            if (before is null || counters.At <= before.At || counters.At - before.At > MaxGap) return;

            _now = Between(before, counters);
            if (_current.Count > 0 && Floor(_current[0].At, Minute) != Floor(_now.At, Minute))
            {
                _minutes.Enqueue(Average(Floor(_current[0].At, Minute), _current));
                _current.Clear();
            }

            _current.Add(_now);
            while (_minutes.TryPeek(out var oldest) && oldest.At < _now.At - Keep) _minutes.Dequeue();
        }
    }

    /// <summary>Нагрузка за час (по минуте) или сутки (по 5 минут); null — свежих показаний нет.</summary>
    public ServerLoadView? View(ServerLoadRange range, DateTimeOffset now)
    {
        lock (_lock)
        {
            if (_last is null || _now is null || now - _now.At > MaxGap) return null;
            IReadOnlyList<ServerLoadPoint> points = range == ServerLoadRange.Hour
                ? _minutes.Where(p => p.At >= now - TimeSpan.FromHours(1)).ToList()
                : _minutes.GroupBy(p => Floor(p.At, TimeSpan.FromMinutes(5))).Select(g => Average(g.Key, g.ToList())).ToList();
            return new ServerLoadView(_last.Cores, _last.Load1, _last.RamTotal, _last.SwapTotal, _now, points);
        }
    }

    private static ServerLoadPoint Between(LoadCounters from, LoadCounters to)
    {
        var time = to.At - from.At;
        double? cpu = to.CpuTotal <= from.CpuTotal || to.CpuIdle < from.CpuIdle
            ? null
            : Percent(1 - (double)(to.CpuIdle - from.CpuIdle) / (to.CpuTotal - from.CpuTotal));
        // Пара «было — стало» по имени: диск или карту могли подключить между замерами.
        var net = to.Net.Join(from.Net, n => n.Name, n => n.Name, (now, was) => (now, was)).ToList();
        var disks = to.Disks.Join(from.Disks, d => d.Name, d => d.Name, (now, was) => (now, was)).ToList();
        return new ServerLoadPoint(to.At, cpu, cpu, to.RamUsed, to.SwapUsed,
            PerSecond(net.Select(n => n.now.ReceivedBytes - n.was.ReceivedBytes), time),
            PerSecond(net.Select(n => n.now.SentBytes - n.was.SentBytes), time),
            PerSecond(disks.Select(d => d.now.ReadBytes - d.was.ReadBytes), time),
            PerSecond(disks.Select(d => d.now.WrittenBytes - d.was.WrittenBytes), time),
            disks.Count == 0 || disks.Any(d => d.now.BusyMs < d.was.BusyMs)
                ? null
                : Percent(disks.Max(d => d.now.BusyMs - d.was.BusyMs) / time.TotalMilliseconds));
    }

    /// <summary>Байт в секунду суммой по устройствам; устройств нет или счётчик пошёл назад — null.</summary>
    private static long? PerSecond(IEnumerable<long> deltas, TimeSpan time)
    {
        var list = deltas.ToList();
        return list.Count == 0 || list.Any(d => d < 0) ? null : (long)(list.Sum() / time.TotalSeconds);
    }

    private static double Percent(double share) => Math.Round(Math.Clamp(share * 100, 0, 100), 1);

    private static ServerLoadPoint Average(DateTimeOffset at, IReadOnlyCollection<ServerLoadPoint> points) => new(at,
        Rounded(points.Average(p => p.Cpu)), points.Max(p => p.CpuMax), (long)points.Average(p => p.RamUsed), (long)points.Average(p => p.SwapUsed),
        (long?)points.Average(p => p.NetIn), (long?)points.Average(p => p.NetOut), (long?)points.Average(p => p.DiskRead),
        (long?)points.Average(p => p.DiskWrite), Rounded(points.Average(p => p.DiskBusy)));

    private static double? Rounded(double? value) => value is { } v ? Math.Round(v, 1) : null;

    private static DateTimeOffset Floor(DateTimeOffset at, TimeSpan step) => new(at.UtcTicks - at.UtcTicks % step.Ticks, TimeSpan.Zero);
}
