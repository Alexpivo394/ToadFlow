using Alexpivo394.Revit.Clash.Rules;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Clash.Parts;
using ToadFlow.Server.Clash.Reports;
using ToadFlow.Server.Data;

namespace ToadFlow.Server.Clash.Collisions;

/// <summary>Группа коллизий по значению фильтра.</summary>
/// <param name="Key">Значение фильтра, которым список отбирает строки группы (<c>check</c>, <c>setpair</c>, <c>pair</c>, <c>level</c>, <c>model</c>).</param>
/// <param name="Count">Коллизии группы под фильтром.</param>
/// <param name="MaxDepthMm">Глубина самой глубокой из них.</param>
public sealed record KeyGroup(string Key, string Label, int Count, float MaxDepthMm);

/// <param name="By">Чем сгруппировано: <c>check</c>, <c>setpair</c>, <c>pair</c>, <c>level</c>, <c>model</c>.</param>
/// <param name="Groups">Групп под фильтром.</param>
/// <param name="Collisions">Коллизий без повторов: коллизия двух проверок или двух уровней входит в обе группы, но считается один раз.</param>
public sealed record KeyGroupPage(string By, int Groups, int Collisions, IReadOnlyList<KeyGroup> Items);

/// <summary>
///     Группировка коллизий по значению фильтра: проверке, паре наборов (внутри проверки), паре разделов, уровню или модели. Строки
///     группы список берёт обычным запросом с этим значением в фильтре, поэтому группа и её строки считаются одинаково.
/// </summary>
public static class KeyGroups
{
    public const string Check = "check";
    public const string SetPair = "setpair";
    public const string Pair = "pair";
    public const string Level = "level";
    public const string Model = "model";

    private static readonly string[] Kinds = [Check, SetPair, Pair, Level, Model];

    /// <summary>Вид группировки из параметра <c>group</c>; null — не группировка по ключу (нет, <c>none</c> или <c>element</c>).</summary>
    public static string? Requested(string? group)
    {
        var value = group?.Trim().ToLowerInvariant();
        return value is not null && Kinds.Contains(value) ? value : null;
    }

    public const string NeedCheck = "Выберите проверку: пары наборов считаются внутри неё";

    /// <summary>Подпись группы «без уровня».</summary>
    public const string NoLevel = "Без уровня";

    /// <summary>Конфигурации утверждённых версий частей.</summary>
    public static async Task<Dictionary<Guid, ClashConfiguration>> ApprovedConfigsAsync(ToadFlowDb db, IReadOnlyCollection<Guid> partIds, CancellationToken ct)
    {
        var rows = await db.Set<ClashPart>().AsNoTracking().Where(p => partIds.Contains(p.Id) && p.ApprovedVersion != null)
            .Join(db.Set<ClashPartVersion>().AsNoTracking(), p => new { PartId = p.Id, Version = p.ApprovedVersion!.Value },
                v => new { v.PartId, v.Version }, (p, v) => new { p.Id, v.ConfigurationJson })
            .ToListAsync(ct);
        return rows.ToDictionary(r => r.Id, r => ConfigurationJson.Deserialize(r.ConfigurationJson));
    }

    /// <summary>Проверки конфигурации в порядке матрицы: ключ, подпись «A × B» и группы.</summary>
    public static IEnumerable<(string Key, string Label, Guid A, Guid B)> ChecksOf(ClashConfiguration config)
    {
        for (var i = 0; i < config.Groups.Count; i++)
        for (var j = i; j < config.Groups.Count; j++)
        {
            var (a, b) = (config.Groups[i], config.Groups[j]);
            if (config.CellFor(a.Id, b.Id) is not { Enabled: true }) continue;
            yield return (DraftResultEndpoints.CheckKey(a.Id, b.Id), $"{a.Name} × {b.Name}", a.Id, b.Id);
        }
    }

    /// <summary>
    ///     Коллизии части в паре наборов <paramref name="setPair" /> (<c>{A:N}|{B:N}</c>) проверки <paramref name="check" />: Id или null,
    ///     если фильтра нет. Пара наборов коллизии — как в черновике: первый набор каждой стороны из группы проверки.
    /// </summary>
    public static async Task<Guid[]?> SetPairIdsAsync(ToadFlowDb db, Guid partId, string? check, string? setPair, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(setPair)) return null;
        if (string.IsNullOrWhiteSpace(check)) return [];
        var config = (await ApprovedConfigsAsync(db, [partId], ct)).GetValueOrDefault(partId);
        if (config is null) return [];
        var cell = ChecksOf(config).FirstOrDefault(c => c.Key == check);
        if (cell.Key is null) return [];
        var (a, b) = (cell.A, cell.B);
        var setGroups = config.Sets.ToDictionary(s => s.Id, s => s.GroupId);
        var rows = await db.Set<ClashCollision>().AsNoTracking().Where(c => c.PartId == partId && c.Checks.Contains(check))
            .Select(c => new { c.Id, c.SetsA, c.SetsB }).ToListAsync(ct);
        var wanted = setPair.Trim();
        return rows.Where(r => DraftResultEndpoints.SetPairKey(DraftResultEndpoints.SetPair(r.SetsA, r.SetsB, (a, b), setGroups)) == wanted)
            .Select(r => r.Id).ToArray();
    }

    /// <summary>Все группы выборки в порядке показа: проверки — по матрице, пары разделов — по справочнику, уровни — снизу вверх, модели и пары наборов — по подписи.</summary>
    /// <param name="partIds">Части выборки — для подписей проверок и наборов.</param>
    /// <param name="check">Для <see cref="SetPair" />: проверка, внутри которой считаются пары наборов.</param>
    /// <param name="modelNames">Имена моделей по ключам.</param>
    public static async Task<List<KeyGroup>> AllAsync(IQueryable<ClashCollision> query, string by, ToadFlowDb db, IReadOnlyCollection<Guid> partIds, string? check,
        DisciplineOrder order, Func<IReadOnlyList<string>, Task<Dictionary<string, string>>> modelNames, CancellationToken ct)
    {
        switch (by)
        {
            case Pair:
            {
                var pairs = await query.GroupBy(c => c.DisciplinePair).Select(g => new { g.Key, Count = g.Count(), Max = g.Max(c => c.DepthMm) }).ToListAsync(ct);
                var ranks = await order.LoadAsync(pairs.SelectMany(p =>
                {
                    var (a, b) = DisciplineRanks.Split(p.Key);
                    return new[] { a, b };
                }), ct);
                return pairs.Select(p =>
                    {
                        var (a, b) = DisciplineRanks.Split(p.Key);
                        return (Rank: ranks.PairRank(a, b), Group: new KeyGroup(p.Key, ranks.Label(a, b), p.Count, p.Max));
                    })
                    .OrderBy(p => p.Rank.First).ThenBy(p => p.Rank.Second).ThenBy(p => p.Group.Label, StringComparer.CurrentCultureIgnoreCase)
                    .Select(p => p.Group).ToList();
            }
            case Level:
            {
                var sides = query.Where(c => c.LevelA != null && c.LevelA != "").Select(c => new { c.Id, Value = c.LevelA!, c.Z, c.DepthMm })
                    .Union(query.Where(c => c.LevelB != null && c.LevelB != "").Select(c => new { c.Id, Value = c.LevelB!, c.Z, c.DepthMm }))
                    .Union(query.Where(c => (c.LevelA == null || c.LevelA == "") && (c.LevelB == null || c.LevelB == ""))
                        .Select(c => new { c.Id, Value = CollisionLevel.None, c.Z, c.DepthMm }));
                var levels = await sides.GroupBy(s => s.Value)
                    .Select(g => new { g.Key, Count = g.Count(), MinZ = g.Min(s => s.Z), Max = g.Max(s => s.DepthMm) }).ToListAsync(ct);
                return levels.OrderBy(l => l.Key == CollisionLevel.None).ThenBy(l => l.MinZ).ThenBy(l => l.Key, StringComparer.CurrentCultureIgnoreCase)
                    .Select(l => new KeyGroup(l.Key, l.Key == CollisionLevel.None ? NoLevel : l.Key, l.Count, l.Max)).ToList();
            }
            case Model:
            {
                var sides = query.Select(c => new { c.Id, Value = c.ModelA, c.DepthMm }).Union(query.Select(c => new { c.Id, Value = c.ModelB, c.DepthMm }));
                var models = await sides.GroupBy(s => s.Value).Select(g => new { g.Key, Count = g.Count(), Max = g.Max(s => s.DepthMm) }).ToListAsync(ct);
                var names = await modelNames(models.Select(m => m.Key).ToList());
                // Фильтр модели принимает имя и выбирает все одноимённые модели — группа тоже одна на имя.
                return models.GroupBy(m => names.GetValueOrDefault(m.Key, m.Key))
                    .Select(g => new KeyGroup(g.Key, g.Key, g.Sum(m => m.Count), g.Max(m => m.Max)))
                    .OrderBy(g => g.Label, StringComparer.CurrentCultureIgnoreCase).ToList();
            }
            case Check:
            {
                var checks = await query.SelectMany(c => c.Checks.Select(k => new { Key = k, c.DepthMm })).GroupBy(x => x.Key)
                    .Select(g => new { g.Key, Count = g.Count(), Max = g.Max(x => x.DepthMm) }).ToListAsync(ct);
                // Порядок и подписи — по матрицам частей; ключ проверки групп разделов одинаков во всех частях, поэтому в «Моих»
                // одна группа «АР × ОВ» на все части.
                var known = new Dictionary<string, (int Index, string Label)>();
                var configs = await ApprovedConfigsAsync(db, partIds, ct);
                var index = 0;
                foreach (var config in configs.Values)
                foreach (var c in ChecksOf(config))
                    known.TryAdd(c.Key, (index++, c.Label));
                return checks.Select(c => known.TryGetValue(c.Key, out var k)
                        ? (k.Index, Group: new KeyGroup(c.Key, k.Label, c.Count, c.Max))
                        : (int.MaxValue, Group: new KeyGroup(c.Key, c.Key, c.Count, c.Max)))
                    .OrderBy(c => c.Item1).ThenBy(c => c.Group.Label, StringComparer.CurrentCultureIgnoreCase).Select(c => c.Group).ToList();
            }
            case SetPair:
            {
                var partId = partIds.Single();
                var config = (await ApprovedConfigsAsync(db, [partId], ct)).GetValueOrDefault(partId);
                if (config is null || string.IsNullOrWhiteSpace(check)) return [];
                var cell = ChecksOf(config).FirstOrDefault(c => c.Key == check);
                if (cell.Key is null) return [];
                var setGroups = config.Sets.ToDictionary(s => s.Id, s => s.GroupId);
                var setNames = config.Sets.ToDictionary(s => s.Id, s => s.Name);
                var rows = await query.Where(c => c.Checks.Contains(check)).Select(c => new { c.SetsA, c.SetsB, c.DepthMm }).ToListAsync(ct);
                return rows.Select(r => (Pair: DraftResultEndpoints.SetPair(r.SetsA, r.SetsB, (cell.A, cell.B), setGroups), r.DepthMm))
                    .GroupBy(r => r.Pair)
                    .Select(g => new KeyGroup(DraftResultEndpoints.SetPairKey(g.Key),
                        $"{setNames.GetValueOrDefault(g.Key.A, "?")} × {setNames.GetValueOrDefault(g.Key.B, "?")}", g.Count(), g.Max(x => x.DepthMm)))
                    .OrderBy(g => g.Label, StringComparer.CurrentCultureIgnoreCase).ToList();
            }
            default:
                throw new ArgumentOutOfRangeException(nameof(by), by, null);
        }
    }

    /// <summary>Страница групп: <paramref name="size" /> групп с <paramref name="page" />-й страницы.</summary>
    public static async Task<KeyGroupPage> PageAsync(IQueryable<ClashCollision> query, string by, ToadFlowDb db, IReadOnlyCollection<Guid> partIds,
        string? check, DisciplineOrder order, Func<IReadOnlyList<string>, Task<Dictionary<string, string>>> modelNames, int page, int size,
        CancellationToken ct)
    {
        var all = await AllAsync(query, by, db, partIds, check, order, modelNames, ct);
        var collisions = by == SetPair ? all.Sum(g => g.Count) : await query.CountAsync(ct);
        return new KeyGroupPage(by, all.Count, collisions, all.Skip((Math.Max(1, page) - 1) * size).Take(size).ToList());
    }
}
