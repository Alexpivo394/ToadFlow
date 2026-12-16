using Microsoft.EntityFrameworkCore;
using ToadFlow.Contracts.Clash;
using ToadFlow.Server.Clash.Uploads;
using ToadFlow.Server.Data;

namespace ToadFlow.Server.Clash.Images;

/// <summary>
///     Последний слепок каждой модели — тот же порядок, что у ротации (<see cref="SnapshotPublisher.PruneAsync" />): по времени выгрузки,
///     затем по времени публикации. По нему рисуются картинки и 3D коллизий утверждённых проверок: они показывают модель как она есть
///     сейчас, а не на момент прогона.
/// </summary>
internal static class LatestSnapshots
{
    /// <summary>Ключ модели (<c>N</c>) → последний слепок; модели без слепков нет.</summary>
    public static async Task<Dictionary<string, Guid>> MapAsync(ToadFlowDb db, IReadOnlyCollection<Guid>? modelIds, CancellationToken ct) =>
        (await LoadAsync(db, modelIds, ct)).ToDictionary(s => s.Key.ToString("N"), s => s.Value.Id);

    /// <summary>
    ///     Модели прогона с последними слепками. Модель, у которой слепков не осталось, — со слепком прогона: тогда картинка и 3D скажут,
    ///     что выгрузки нет.
    /// </summary>
    public static async Task<List<EngineRunModel>> ActualAsync(ToadFlowDb db, IReadOnlyList<EngineRunModel> models, CancellationToken ct) =>
        Actual(models, await LoadAsync(db, models.Select(m => m.ModelId).Distinct().ToList(), ct));

    /// <summary>Последние слепки моделей этих коллизий — только их: списку и карточке слепки остальных моделей не нужны.</summary>
    public static Task<Dictionary<string, Guid>> OfAsync(ToadFlowDb db, IEnumerable<Collisions.ClashCollision> collisions, CancellationToken ct) =>
        MapAsync(db, collisions.SelectMany(c => new[] { c.ModelA, c.ModelB }).Distinct()
            .Select(key => Guid.TryParse(key, out var id) ? id : (Guid?)null).OfType<Guid>().ToList(), ct);

    internal static List<EngineRunModel> Actual(IReadOnlyList<EngineRunModel> models, IReadOnlyDictionary<Guid, Latest> latest) =>
        models.Select(m => latest.TryGetValue(m.ModelId, out var s) ? m with { SnapshotId = s.Id, GeometryBytes = s.GeometryBytes, ParametersBytes = s.ParametersBytes } : m)
            .ToList();

    internal sealed record Latest(Guid Id, long GeometryBytes, long ParametersBytes);

    /// <param name="modelIds">null — все модели.</param>
    internal static async Task<Dictionary<Guid, Latest>> LoadAsync(ToadFlowDb db, IReadOnlyCollection<Guid>? modelIds, CancellationToken ct)
    {
        var query = db.Set<ClashSnapshot>().AsNoTracking();
        if (modelIds is not null) query = query.Where(s => modelIds.Contains(s.ModelId));
        // Слепков у модели — несколько последних, поэтому выбрать в памяти дешевле и проще, чем оконной функцией.
        var rows = await query.Select(s => new { s.ModelId, s.Id, s.ExtractedAt, s.CreatedAt, s.GeometryBytes, s.ParametersBytes }).ToListAsync(ct);
        return rows.GroupBy(r => r.ModelId)
            .ToDictionary(g => g.Key, g =>
            {
                var top = g.OrderByDescending(r => r.ExtractedAt).ThenByDescending(r => r.CreatedAt).First();
                return new Latest(top.Id, top.GeometryBytes, top.ParametersBytes);
            });
    }
}
