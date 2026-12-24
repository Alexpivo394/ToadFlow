using System.Text.Json;
using System.Text.Json.Nodes;

namespace ToadFlow.RevitServer.Agent.Log;

/// <summary>Состояние чтения лога между запусками.</summary>
public sealed record LogState(LogPlace Place, IReadOnlyList<ClosedOperation> Closed);

/// <summary>Когда машина с моделью последний раз работали: блокировки спрашиваются только у активных моделей.</summary>
public sealed class ModelActivity
{
    private readonly Dictionary<Guid, DateTime> _seen = [];
    private readonly Lock _sync = new();

    public void Touch(Guid model, DateTime at)
    {
        if (model == Guid.Empty) return;
        lock (_sync) _seen[model] = at;
    }

    public HashSet<Guid> Since(DateTime at)
    {
        lock (_sync)
        {
            foreach (var old in _seen.Where(s => s.Value < at).Select(s => s.Key).ToList()) _seen.Remove(old);
            return [.. _seen.Keys];
        }
    }
}

/// <summary>
///     Один лог одного года: читает, разбирает, отдаёт записи и помнит место. Порядок важен: сначала записи попадают в очередь на диск,
///     потом сохраняется место — сбой между ними даёт повтор, который сервер узнаёт по <c>id</c>, а не потерю.
/// </summary>
/// <param name="enqueue">Кладёт записи в очередь; вернулся — они на диске.</param>
public sealed class LogCollector(string path, int year, string serverName, string statePath, Action<IReadOnlyList<JsonObject>> enqueue, ModelActivity? activity = null,
    TimeZoneInfo? zone = null, long maxLag = 1L << 30) : IDisposable
{
    /// <summary>Лог пишется с задержкой: минуту по часам закрываем не сразу.</summary>
    private static readonly TimeSpan Grace = TimeSpan.FromSeconds(30);

    /// <summary>Столько строк подряд ни одна не разобралась — формат другой.</summary>
    private const int ForeignLines = 200;

    /// <summary>Строки похожи, но вызовов среди них нет: поменялись названия.</summary>
    private const int SilentLines = 20_000;

    private readonly string _source = Path.GetFileNameWithoutExtension(path);
    private readonly CallTracker _tracker = new();
    private readonly LogAggregator _aggregator = new(year, serverName, Path.GetFileNameWithoutExtension(path), zone ?? TimeZoneInfo.Local);
    private readonly LogFollower _follower = new(path, maxLag);
    private LogState? _saved;
    private bool _loaded;
    private int _foreign;
    private DateTime _last = DateTime.MinValue;

    public CollectorStatus Status { get; private set; } = new("log", year, true, null);

    private bool Main => _source == "ModelService";

    /// <summary>Прочитать накопившееся.</summary>
    /// <returns>Лог дочитан; false — осталось ещё, шаг можно повторить сразу.</returns>
    public bool Step(DateTime now)
    {
        if (!_loaded)
        {
            _saved = LoadState();
            if (_saved is not null) _aggregator.Restore(_saved.Closed);
            _loaded = true;
        }

        var lines = 0;
        var step = _follower.Read(_saved?.Place, (position, text) =>
        {
            if (!LogLine.TryParse(text, out var line))
            {
                _foreign++;
                return;
            }

            _foreign = 0;
            _last = line.At;
            if (_tracker.Add(position, line, out var error) is { } call)
            {
                _aggregator.Add(call);
                activity?.Touch(call.Model, call.EndedAt);
            }

            if (error is not null) _aggregator.Add(error);
            if (++lines % 1000 != 0) return;
            _tracker.DropLost(line.At);
            _aggregator.Advance(line.At, _tracker.Open);
        });

        if (step.Missing)
        {
            // AdminService.log появляется с первой записью: его отсутствие — не сбой
            Status = Status with { Ok = !Main, Message = Main ? "лог не найден" : null };
            return true;
        }

        if (step.Gap is { } gap) Lose(gap, now);
        // Дочитали — дальше время идёт по часам, иначе последняя минута тихого вечера ждала бы утра.
        var until = step.AtEnd ? Later(_last, now - Grace) : _last;
        _tracker.DropLost(until);
        _aggregator.Advance(until, _tracker.Open);

        var items = _aggregator.TakeItems();
        if (items.Count > 0) enqueue(items);
        SaveState();

        var foreign = _foreign >= ForeignLines || Main && _tracker.LinesSinceCall >= SilentLines;
        Status = Status with { Ok = !foreign, Message = foreign ? "формат лога не распознан" : null };
        return step.AtEnd;
    }

    public void Dispose() => _follower.Dispose();

    private static DateTime Later(DateTime a, DateTime b) => a > b ? a : b;

    private void Lose(string reason, DateTime now)
    {
        _tracker.Reset();
        _aggregator.Reset();
        var local = new DateTimeOffset(now, (zone ?? TimeZoneInfo.Local).GetUtcOffset(now));
        enqueue([new JsonObject
        {
            ["type"] = "error", ["at"] = local.ToUniversalTime(), ["year"] = year, ["source"] = _source, ["kind"] = "LogGap", ["text"] = $"Часть лога пропущена: {reason}",
            ["count"] = 1
        }]);
    }

    private LogState? LoadState()
    {
        try
        {
            return File.Exists(statePath) ? JsonSerializer.Deserialize<LogState>(File.ReadAllText(statePath), JsonSerializerOptions.Web) : null;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            return null; // место потеряно — читаем с конца
        }
    }

    private void SaveState()
    {
        var needed = _follower.Position;
        foreach (var call in _tracker.Open) needed = LogPosition.Min(needed, call.Position);
        if (_aggregator.Needed is { } position) needed = LogPosition.Min(needed, position);
        if (_follower.PlaceOf(needed) is not { } place) return;

        var state = new LogState(place, _aggregator.Closed);
        if (_saved is not null && _saved.Place == place && _saved.Closed.SequenceEqual(state.Closed)) return;
        _saved = state;
        AtomicFile.Write(statePath, JsonSerializer.Serialize(state, JsonSerializerOptions.Web));
    }
}
