using System.Text.Json;
using System.Text.Json.Nodes;
using ToadFlow.RevitServer.Agent.Log;

namespace ToadFlow.RevitServer.Agent.Models;

/// <summary>
///     Блокировки одного года: из админки — одним запросом на весь сервер, незавершённые операции — у каждой модели отдельно. Операции раз
///     в 5 минут у тех моделей, с кем сейчас работают, и у уже занятых; раз в час — у всех: забытая запись держится сутками как раз на модели, с
///     которой никто не работает.
/// </summary>
public sealed class LockCollector(int year, RestClient rest, ModelActivity activity, Func<IReadOnlyDictionary<Guid, string>> paths, Action<IReadOnlyList<JsonObject>> enqueue)
{
    private static readonly TimeSpan Active = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan Full = TimeSpan.FromHours(1);
    private const int MaxFailures = 3;

    private Dictionary<string, ModelLock> _locks = [];
    private DateTimeOffset _fullAt = DateTimeOffset.MinValue;

    public CollectorStatus Status { get; private set; } = new("locks", year, true, null);

    public async Task CollectAsync(DateTimeOffset now, CancellationToken ct)
    {
        var known = paths();
        if (known.Count == 0) return; // список моделей ещё не собран

        var full = now - _fullAt >= Full;
        var active = activity.Since(now.LocalDateTime - Active);
        var asked = known.Where(m => full || active.Contains(m.Key) || _locks.ContainsKey(m.Value)).Select(m => m.Value).ToList();

        var locks = _locks.Where(l => known.Values.Contains(l.Key)).ToDictionary();
        var failures = 0;
        string? failure = null;
        foreach (var path in asked)
        {
            try
            {
                var found = await rest.LocksAsync(year, path, ct);
                failures = 0;
                locks.Remove(path);
                if (found.Count > 0) locks[path] = found.MinBy(l => l.Since)! with { Path = path };
            }
            catch (Exception exception) when (IsRestFailure(exception, ct))
            {
                failure = Reason(exception);
                // Модель удалили между обходами — один отказ; отказывают все подряд — сервер не отвечает, и список неполон.
                if (++failures < MaxFailures) continue;
                Status = Status with { Ok = false, Message = $"REST Revit Server: {failure}" };
                return;
            }
        }

        _locks = locks;
        if (full) _fullAt = now;

        List<string>? admin = null;
        try
        {
            admin = await rest.AdminLocksAsync(year, ct);
            Status = Status with { Ok = true, Message = null };
        }
        catch (Exception exception) when (IsRestFailure(exception, ct))
        {
            Status = Status with { Ok = false, Message = $"REST Revit Server, блокировки админки: {Reason(exception)}" };
        }

        var guids = known.ToDictionary(m => m.Value, m => m.Key);
        var item = new JsonObject
        {
            ["type"] = "locks",
            ["at"] = now.ToUniversalTime(),
            ["year"] = year,
            ["locks"] = new JsonArray(locks.Values.Select(l => (JsonNode)new JsonObject
            {
                ["guid"] = guids[l.Path], ["path"] = l.Path, ["user"] = l.User, ["since"] = l.Since,
                ["options"] = l.Options, ["lockType"] = l.Type
            }).ToArray())
        };
        // Нет ответа — нет и поля: пустой список значил бы, что всё разблокировано.
        if (admin is not null) item["adminLocks"] = new JsonArray(admin.Select(p => (JsonNode)p).ToArray());
        enqueue([item]);
    }

    private static bool IsRestFailure(Exception exception, CancellationToken ct) =>
        exception is HttpRequestException or JsonException or IOException || exception is OperationCanceledException && !ct.IsCancellationRequested;

    private static string Reason(Exception exception) => exception is OperationCanceledException ? "нет ответа за минуту" : exception.Message;
}
