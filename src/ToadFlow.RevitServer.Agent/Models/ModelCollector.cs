using System.Text.Json;
using System.Text.Json.Nodes;

namespace ToadFlow.RevitServer.Agent.Models;

/// <summary>Что уже известно о модели; <see cref="ChangedAt" /> не изменилось — спрашивать сервер незачем.</summary>
/// <param name="LastDay">До какого дня история отправлена.</param>
public sealed record KnownModel(Guid Guid, long SizeBytes, DateTimeOffset? ModifiedAt, DateTime ChangedAt, DateOnly? LastDay);

/// <summary>Модели одного года: список — с диска, размер, GUID и история — у REST, и только у изменившихся.</summary>
public sealed class ModelCollector(int year, string root, RestClient rest, string statePath, Action<IReadOnlyList<JsonObject>> enqueue, TimeZoneInfo? zone = null)
{
    /// <summary>Первая загрузка: столько дней истории. Старше сервер по умолчанию всё равно не хранит.</summary>
    private const int FirstDays = 400;

    /// <summary>Столько отказов подряд — REST не отвечает: остальное спросим через час, а не будем ждать таймаута на каждой модели.</summary>
    private const int MaxFailures = 3;

    private readonly TimeZoneInfo _zone = zone ?? TimeZoneInfo.Local;
    private Dictionary<string, KnownModel> _known = [];
    private bool _loaded;

    public CollectorStatus Status { get; private set; } = new("models", year, true, null);

    /// <summary>GUID → путь: в логе модель названа только GUID.</summary>
    public IReadOnlyDictionary<Guid, string> Paths { get; private set; } = new Dictionary<Guid, string>();

    public async Task CollectAsync(DateTimeOffset now, CancellationToken ct)
    {
        if (!_loaded) Load();
        var tree = ModelWalker.Walk(root);
        if (!tree.Complete && tree.Models.Count == 0)
        {
            Status = Status with { Ok = false, Message = "папка моделей недоступна" };
            return;
        }

        var failures = 0;
        string? failure = null;
        // Недавно изменённые — первыми: в первый проход полная история всех моделей идёт долго.
        foreach (var model in tree.Models.OrderByDescending(m => m.ChangedAt))
        {
            var known = _known.GetValueOrDefault(model.Path);
            if (known is not null && known.ChangedAt == model.ChangedAt) continue;
            if (failures >= MaxFailures) break;
            try
            {
                await UpdateAsync(model, known, now, ct);
                failures = 0;
            }
            catch (Exception exception) when (exception is HttpRequestException or JsonException or KeyNotFoundException or FormatException or IOException
                                                  || exception is OperationCanceledException && !ct.IsCancellationRequested)
            {
                failures++;
                failure = exception is OperationCanceledException ? "нет ответа за минуту" : exception.Message;
            }
        }

        var present = tree.Models.Select(m => m.Path).ToHashSet();
        var ready = _known.Where(k => present.Contains(k.Key)).ToList();
        if (tree.Complete && ready.Count != _known.Count)
        {
            _known = ready.ToDictionary();
            Save();
        }

        Paths = ready.GroupBy(k => k.Value.Guid).ToDictionary(g => g.Key, g => g.First().Key);
        // Полный список — только если известна каждая модель: иначе непрочитанную сервер посчитал бы удалённой.
        var complete = tree.Complete && ready.Count == present.Count;
        enqueue([new JsonObject
        {
            ["type"] = "models",
            ["at"] = now.ToUniversalTime(),
            ["year"] = year,
            ["complete"] = complete,
            ["models"] = new JsonArray(ready.Select(k => (JsonNode)new JsonObject
            {
                ["guid"] = k.Value.Guid, ["path"] = k.Key, ["sizeBytes"] = k.Value.SizeBytes, ["modifiedAt"] = k.Value.ModifiedAt
            }).ToArray())
        }]);
        Status = Status with { Ok = failure is null, Message = failure is null ? null : $"REST Revit Server: {failure}" };
    }

    private async Task UpdateAsync(ModelFolder model, KnownModel? known, DateTimeOffset now, CancellationToken ct)
    {
        var info = await rest.InfoAsync(year, model.Path, ct);
        var history = await rest.HistoryAsync(year, model.Path, ct);
        // Последний отправленный день шлём снова: в нём могли появиться новые версии. Модель на том же пути, но другая — с начала.
        var from = known?.Guid == info.Guid && known.LastDay is { } last ? last : Day(now).AddDays(-FirstDays);
        var days = history.GroupBy(v => Day(v.At)).Where(d => d.Key >= from && d.Key <= Day(now)).OrderBy(d => d.Key).ToList();
        if (days.Count > 0)
            enqueue(days.Select(d => new JsonObject
            {
                ["type"] = "modelDay",
                ["year"] = year,
                ["guid"] = info.Guid,
                ["day"] = d.Key.ToString("yyyy-MM-dd"),
                ["versions"] = d.Count(),
                ["sizeBytes"] = d.MaxBy(v => v.At)!.SizeBytes,
                ["authors"] = new JsonArray(d.Where(v => v.Author is not null).Select(v => v.Author!).Distinct().Select(a => (JsonNode)a).ToArray())
            }).ToList());

        _known[model.Path] = new KnownModel(info.Guid, info.SizeBytes, info.ModifiedAt, model.ChangedAt, days.Count > 0 ? days[^1].Key : known?.LastDay);
        // После каждой модели: перезапуск посреди первой загрузки не начинает её заново.
        Save();
    }

    private DateOnly Day(DateTimeOffset at) => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(at, _zone).DateTime);

    private void Load()
    {
        _loaded = true;
        try
        {
            if (File.Exists(statePath)) _known = JsonSerializer.Deserialize<Dictionary<string, KnownModel>>(File.ReadAllText(statePath)) ?? [];
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            _known = []; // спросим сервер заново
        }
    }

    private void Save() => AtomicFile.Write(statePath, JsonSerializer.Serialize(_known));
}
