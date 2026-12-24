using System.Text.Json.Nodes;

namespace ToadFlow.RevitServer.Agent.Load;

/// <summary>Замеры раз в 10 с складываются в минуту: среднее и пик процессора, задержка дисков за всю минуту.</summary>
public sealed class LoadCollector(ILoadSource source)
{
    /// <summary>Между замерами прошло больше — служба стояла или машина спала: среднее по такому промежутку ничего не значит.</summary>
    private static readonly TimeSpan MaxGap = TimeSpan.FromMinutes(1);

    private readonly List<LoadSnapshot> _minute = [];
    private double? _peak;

    /// <summary>Последнее показание: место на дисках нужно и карточке сервера.</summary>
    public LoadSnapshot? Last => _minute.LastOrDefault();

    /// <summary>Снять показания; на первом замере новой минуты вернуть запись о прошлой.</summary>
    public JsonObject? Sample(DateTimeOffset now)
    {
        var snapshot = source.Read(now);
        if (_minute.Count == 0) return Restart(snapshot);
        if (snapshot.At - _minute[^1].At > MaxGap || snapshot.At <= _minute[^1].At) return Restart(snapshot);

        if (LoadMath.Cpu(_minute[^1], snapshot) is { } cpu) _peak = Math.Max(_peak ?? 0, cpu);
        _minute.Add(snapshot);
        var start = Floor(_minute[0].At);
        if (Floor(now) == start) return null;

        // Замер, открывший новую минуту, закрывает прошлую и начинает следующую: между минутами нет щели.
        var item = Item(start, _minute[0], snapshot);
        Restart(snapshot);
        return item;
    }

    private JsonObject? Restart(LoadSnapshot snapshot)
    {
        _minute.Clear();
        _minute.Add(snapshot);
        _peak = null;
        return null;
    }

    private JsonObject Item(DateTimeOffset start, LoadSnapshot from, LoadSnapshot to)
    {
        var disks = new JsonArray();
        foreach (var disk in to.Disks)
            if (from.Disks.FirstOrDefault(d => d.Drive == disk.Drive) is { } before)
                disks.Add(new JsonObject
                {
                    ["drive"] = disk.Drive,
                    ["latencyMs"] = LoadMath.LatencyMs(before, disk),
                    ["queue"] = Math.Round(_minute.SelectMany(s => s.Disks).Where(d => d.Drive == disk.Drive).Average(d => d.Queue), 2),
                    ["freeBytes"] = disk.FreeBytes
                });

        return new JsonObject
        {
            ["type"] = "load",
            ["at"] = start.ToUniversalTime(),
            ["cpu"] = LoadMath.Cpu(from, to),
            ["cpuMax"] = _peak,
            ["ramUsedMb"] = (int)_minute.Average(s => s.RamUsedMb),
            ["w3wpMb"] = _minute.Max(s => s.W3wpMb),
            ["netInBytes"] = LoadMath.PerSecond(from.NetIn, to.NetIn, to.At - from.At),
            ["netOutBytes"] = LoadMath.PerSecond(from.NetOut, to.NetOut, to.At - from.At),
            ["disks"] = disks
        };
    }

    private static DateTimeOffset Floor(DateTimeOffset at) => new(at.Ticks - at.Ticks % TimeSpan.TicksPerMinute, at.Offset);
}
