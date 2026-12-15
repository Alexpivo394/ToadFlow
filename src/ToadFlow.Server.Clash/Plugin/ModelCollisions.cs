using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Clash.Collisions;
using ToadFlow.Server.Clash.Parts;
using ToadFlow.Server.Clash.Reports;
using ToadFlow.Server.Data;

namespace ToadFlow.Server.Clash.Plugin;

/// <param name="Status">Как у «Моих»: <c>open</c> (по умолчанию), <c>fake</c>, <c>fixed</c>, <c>gone</c>, <c>all</c> или имена статусов.</param>
/// <param name="Group"><c>mine</c> — правит сторона модели или обе, <c>other</c> — взяла другая сторона, <c>all</c> (по умолчанию).</param>
/// <param name="Pair">Пара разделов, как <see cref="ClashCollision.DisciplinePair" />.</param>
/// <param name="Level">Ключ уровня (<see cref="CollisionLevel.Key" />); <c>-</c> — без уровня.</param>
/// <param name="Q">Номер коллизии, ElementId или UniqueId элемента.</param>
/// <param name="Since"><c>unseen</c> — только новые для пользователя (<see cref="MyCollisions.Unseen" />).</param>
/// <param name="Part">Часть проекта (корпус): только её коллизии и счётчики. Нет такой среди утверждённых — пустая страница.</param>
/// <param name="Check">Ключ проверки (клетки матрицы).</param>
/// <param name="Model">Имя модели другой стороны.</param>
/// <param name="Category">Категория элемента любой из сторон.</param>
/// <param name="StuckDays">Только висящие: открытые, без записей в ленте столько дней.</param>
/// <param name="GroupBy">
///     Строки по группам: <c>check</c>, <c>setpair</c> (с <see cref="Check" />), <c>pair</c>, <c>level</c>, <c>model</c>. Строка — в одной
///     группе (коллизия двух проверок — в первой по матрице), группы — в <see cref="ModelCollisionPage.Groups" />.
/// </param>
/// <param name="SetPair">Пара наборов проверки <see cref="Check" />: <c>{A:N}|{B:N}</c>.</param>
public sealed record ModelCollisionQuery(string? Status = null, string? Group = null, string? Pair = null, string? Level = null, string? Q = null,
    string? Since = null, Guid? Part = null, string? Check = null, string? Model = null, string? Category = null, int? StuckDays = null,
    string? GroupBy = null, string? SetPair = null);

/// <summary>
///     Коллизии открытой в Revit модели по всем утверждённым частям. Своя сторона — та, чей элемент из этой модели, поэтому
///     список не зависит от разделов пользователя. Порядок: «мне править», пара по справочнику, уровень снизу вверх, №.
/// </summary>
public sealed class ModelCollisions(ToadFlowDb db, DisciplineOrder order, TimeProvider time)
{
    public const int DefaultPageSize = 100;

    /// <returns>null — модели с таким ключом нет.</returns>
    public async Task<ModelCollisionPage?> PageAsync(string key, ModelCollisionQuery query, int page, int size, Guid userId, CancellationToken ct)
    {
        if (!Guid.TryParse(key, out var id) || !await db.Set<ClashModel>().AnyAsync(m => m.Id == id, ct)) return null;
        var model = id.ToString("N");
        var parts = await MyCollisions.PartsAsync(db, ct);
        var approvedIds = parts.Select(p => p.Id).ToArray();
        // Нет такой части среди утверждённых — пустой набор: страница пустая, ошибки нет.
        var partIds = query.Part is { } wanted ? approvedIds.Where(p => p == wanted).ToArray() : approvedIds;

        IQueryable<ClashCollision> OfParts(Guid[] ids) =>
            db.Set<ClashCollision>().AsNoTracking().Where(c => ids.Contains(c.PartId) && (c.ModelA == model || c.ModelB == model));
        // Поиск и «новые для меня» сужают и список, и фасет частей.
        IQueryable<ClashCollision> BySearch(IQueryable<ClashCollision> q)
        {
            if (!string.IsNullOrWhiteSpace(query.Q))
                q = new CollisionFilter("all", null, null, null, null, null, null, query.Q, null).Apply(q, db, new Dictionary<string, string>(), time.GetUtcNow());
            return string.Equals(query.Since?.Trim(), "unseen", StringComparison.OrdinalIgnoreCase) ? MyCollisions.Unseen(db, q, userId) : q;
        }

        var now = time.GetUtcNow();
        var check = string.IsNullOrWhiteSpace(query.Check) ? null : query.Check.Trim();
        var category = string.IsNullOrWhiteSpace(query.Category) ? null : query.Category.Trim();
        var others = string.IsNullOrWhiteSpace(query.Model)
            ? null
            : (await db.Set<ClashModel>().AsNoTracking().Where(m => m.Name == query.Model.Trim()).Select(m => m.Id).ToListAsync(ct))
            .Select(g => g.ToString("N")).ToArray();
        var stuckBefore = query.StuckDays is > 0 and var days ? now - TimeSpan.FromDays(days) : (DateTimeOffset?)null;
        Guid[]? inSetPair = null;
        if (!string.IsNullOrWhiteSpace(query.SetPair))
        {
            var found = new List<Guid>();
            foreach (var partId in approvedIds) found.AddRange(await KeyGroups.SetPairIdsAsync(db, partId, check, query.SetPair, ct) ?? []);
            inSetPair = found.ToArray();
        }

        // Фильтры проверки, модели, категории, пары наборов и «висящие»; skip — фильтр, который не применять (его собственный фасет).
        IQueryable<ClashCollision> ByExtra(IQueryable<ClashCollision> q, string skip = "")
        {
            if (check is not null && skip != KeyGroups.Check) q = q.Where(c => c.Checks.Contains(check));
            if (inSetPair is not null && skip != KeyGroups.Check) q = q.Where(c => inSetPair.Contains(c.Id));
            if (others is not null && skip != KeyGroups.Model)
                q = q.Where(c => (others.Contains(c.ModelA) && c.ModelB == model) || (others.Contains(c.ModelB) && c.ModelA == model));
            if (category is not null && skip != "category") q = q.Where(c => c.CategoryA == category || c.CategoryB == category);
            return stuckBefore is { } before ? Overview.OverviewEndpoints.Stuck(db, q, before) : q;
        }

        var source = OfParts(partIds);
        var open = CollisionEndpoints.Open;
        var modelOpen = source.Where(c => open.Contains(c.Status));
        var searched = BySearch(source);
        source = ByExtra(searched);

        var statuses = MyCollisions.Statuses(query.Status);
        var group = query.Group?.Trim().ToLowerInvariant();
        var pair = string.IsNullOrWhiteSpace(query.Pair) ? null : query.Pair.Trim();
        var level = string.IsNullOrWhiteSpace(query.Level) ? null : query.Level.Trim() == CollisionLevel.None ? "" : query.Level.Trim();

        IQueryable<ClashCollision> ByStatus(IQueryable<ClashCollision> q) => statuses is null ? q : q.Where(c => statuses.Contains(c.Status));
        IQueryable<ClashCollision> ByPair(IQueryable<ClashCollision> q) => pair is null ? q : q.Where(c => c.DisciplinePair == pair);
        IQueryable<ClashCollision> ByLevel(IQueryable<ClashCollision> q) => level is null
            ? q
            : q.Where(c => (c.LevelA == c.LevelB || c.LevelB == null ? c.LevelA ?? "" : c.LevelA == null ? c.LevelB : c.LevelA + " / " + c.LevelB) == level);
        IQueryable<ClashCollision> ByGroup(IQueryable<ClashCollision> q) => group switch
        {
            "mine" => q.Where(c => c.Assignee == CollisionAssignee.Both || (c.Assignee == CollisionAssignee.SideA && c.ModelA == model)
                                                                        || (c.Assignee == CollisionAssignee.SideB && c.ModelB == model)),
            "other" => q.Where(c => !(c.Assignee == CollisionAssignee.Both || (c.Assignee == CollisionAssignee.SideA && c.ModelA == model)
                                                                           || (c.Assignee == CollisionAssignee.SideB && c.ModelB == model))),
            _ => q
        };

        // Пары и уровни выборки без фильтров пары и уровня: из них и порядок строк, и оба фасета.
        var groups = await ByGroup(ByStatus(source))
            .Select(c => new
            {
                c.DisciplinePair,
                c.Z,
                Level = c.LevelA == c.LevelB || c.LevelB == null ? c.LevelA ?? "" : c.LevelA == null ? c.LevelB : c.LevelA + " / " + c.LevelB
            })
            .GroupBy(x => new { x.DisciplinePair, x.Level })
            .Select(g => new { g.Key.DisciplinePair, g.Key.Level, MinZ = g.Min(x => x.Z), Count = g.Count() })
            .ToListAsync(ct);

        var ranks = await order.LoadAsync(groups.SelectMany(g =>
        {
            var (a, b) = DisciplineRanks.Split(g.DisciplinePair);
            return new[] { a, b };
        }), ct);
        var pairs = groups.Select(g => g.DisciplinePair).Distinct()
            .Select(p =>
            {
                var (a, b) = DisciplineRanks.Split(p);
                return (Pair: p, Rank: ranks.PairRank(a, b), Label: ranks.Label(a, b));
            })
            .OrderBy(p => p.Rank.First).ThenBy(p => p.Rank.Second).ThenBy(p => p.Label, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
        var pairKeys = pairs.Select(p => p.Pair).ToArray();
        var pairIndex = pairKeys.Select((p, i) => (p, i)).ToDictionary(x => x.p, x => x.i);
        var levelKeys = groups
            .OrderBy(g => pairIndex[g.DisciplinePair]).ThenBy(g => g.Level.Length == 0).ThenBy(g => g.MinZ)
            .ThenBy(g => g.Level, StringComparer.CurrentCultureIgnoreCase)
            .Select(g => CollisionLevel.Composite(g.DisciplinePair, g.Level)).ToArray();

        var pairFacet = pairs
            .Select(p => new FacetView(p.Pair, p.Label, groups.Where(g => g.DisciplinePair == p.Pair && (level is null || g.Level == level)).Sum(g => g.Count)))
            .Where(f => f.Count > 0).ToList();
        var levelFacet = groups.Where(g => pair is null || g.DisciplinePair == pair)
            .GroupBy(g => g.Level)
            .Select(g => (Level: g.Key, MinZ: g.Min(x => x.MinZ), Count: g.Sum(x => x.Count)))
            .OrderBy(l => l.Level.Length == 0).ThenBy(l => l.MinZ).ThenBy(l => l.Level, StringComparer.CurrentCultureIgnoreCase)
            .Select(l => l.Level.Length == 0 ? new FacetView(CollisionLevel.None, "Без уровня", l.Count) : new FacetView(l.Level, l.Level, l.Count))
            .ToList();

        var byStatus = await ByGroup(ByPair(ByLevel(source))).GroupBy(c => c.Status).Select(g => new { g.Key, Count = g.Count() }).ToListAsync(ct);
        var statusFacet = new List<FacetView>
        {
            new("open", "Открытые", byStatus.Where(s => open.Contains(s.Key)).Sum(s => s.Count)),
            new("fake", "Фиктивные", byStatus.Where(s => s.Key == CollisionStatus.Fake).Sum(s => s.Count)),
            new("fixed", "Исправленные", byStatus.Where(s => s.Key == CollisionStatus.Fixed).Sum(s => s.Count)),
            new("all", "Все", byStatus.Sum(s => s.Count))
        };

        var ungrouped = ByStatus(ByPair(ByLevel(source)));
        var all = await ungrouped.CountAsync(ct);
        var mine = await ungrouped.CountAsync(c => c.Assignee == CollisionAssignee.Both || (c.Assignee == CollisionAssignee.SideA && c.ModelA == model)
                                                   || (c.Assignee == CollisionAssignee.SideB && c.ModelB == model), ct);

        var filtered = ByGroup(ungrouped);
        var total = group is "mine" ? mine : group is "other" ? all - mine : all;
        var by = KeyGroups.Requested(query.GroupBy);
        if (by == KeyGroups.SetPair && check is null) by = null;
        List<Guid> ids;
        Dictionary<Guid, (string Key, string Label)>? rowGroups = null;
        List<KeyGroup>? groupList = null;
        if (by is null)
            ids = await filtered
                .OrderByDescending(c => c.Assignee == CollisionAssignee.Both || (c.Assignee == CollisionAssignee.SideA && c.ModelA == model)
                                        || (c.Assignee == CollisionAssignee.SideB && c.ModelB == model))
                .ThenBy(CollisionLevel.PairPosition(pairKeys))
                .ThenBy(CollisionLevel.Position(levelKeys))
                .ThenBy(c => c.Number).ThenBy(c => c.PartId)
                .Skip((Math.Max(1, page) - 1) * size).Take(size).Select(c => c.Id).ToListAsync(ct);
        else
        {
            var labels = pairs.ToDictionary(p => p.Pair, p => p.Label);
            var levelOrder = levelFacet.Select((f, i) => (f.Value, i)).ToDictionary(x => x.Value, x => x.i);
            (ids, rowGroups, groupList) = await GroupedAsync(filtered, by, model, check, partIds, pairIndex, levelKeys, labels, levelOrder, page, size, ct);
        }
        var rows = await db.Set<ClashCollision>().AsNoTracking().Where(c => ids.Contains(c.Id)).ToListAsync(ct);
        var index = ids.Select((x, i) => (x, i)).ToDictionary(x => x.x, x => x.i);
        rows = rows.OrderBy(r => index[r.Id]).ToList();

        var names = await MyEndpoints.ModelNamesAsync(db, rows, ct);
        var suggested = await CollisionEndpoints.NumbersAsync(db, rows.Select(r => r.SuggestedPredecessorId).OfType<Guid>().ToList(), ct);
        var latest = await Images.LatestSnapshots.MapAsync(db, null, ct);
        var taken = await MyEndpoints.TakenAsync(db, ids, ct);
        var unseen = await MyCollisions.UnseenAsync(db, ids, userId, ct);
        var partNames = parts.ToDictionary(p => p.Id, p => p.Name);
        var items = rows.Select(c =>
        {
            var who = taken.GetValueOrDefault(c.Id);
            var inGroup = rowGroups?.GetValueOrDefault(c.Id);
            return new ModelCollisionRow(CollisionEndpoints.Row(c, names, suggested, latest), c.PartId, partNames[c.PartId], SideOf(c, model),
                MineToFix(c, model), who?.Name, who?.At, unseen.Contains(c.Id), inGroup?.Key, inGroup?.Label);
        }).ToList();

        var state = await db.Set<ClashUserState>().AsNoTracking().SingleOrDefaultAsync(s => s.UserId == userId, ct);
        var fresh = await MyCollisions.NewSince(db, modelOpen,MyCollisions.Mark(state, time.GetUtcNow())).CountAsync(ct);

        var newForMe = await MyCollisions.Unseen(db, modelOpen, userId).CountAsync(ct);

        // Части: без собственного фильтра, с остальными; в списке — все части, где у модели есть коллизии (счётчик может стать 0).
        var partCounts = (await ByGroup(ByStatus(ByPair(ByLevel(ByExtra(BySearch(OfParts(approvedIds))))))).GroupBy(c => c.PartId)
            .Select(g => new { g.Key, Count = g.Count() }).ToListAsync(ct)).ToDictionary(x => x.Key, x => x.Count);
        var withCollisions = (await OfParts(approvedIds).Select(c => c.PartId).Distinct().ToListAsync(ct)).ToHashSet();
        var partFacet = parts.Where(p => withCollisions.Contains(p.Id)).OrderBy(p => p.Name, StringComparer.CurrentCultureIgnoreCase)
            .Select(p => new FacetView(p.Id.ToString(), p.Name, partCounts.GetValueOrDefault(p.Id))).ToList();

        // Проверки, модели другой стороны и категории: каждый фасет — со всеми фильтрами, кроме своего.
        IQueryable<ClashCollision> Without(string skip) => ByGroup(ByStatus(ByPair(ByLevel(ByExtra(searched, skip)))));
        var checkFacet = (await KeyGroups.AllAsync(Without(KeyGroups.Check), KeyGroups.Check, db, partIds, null, order, keys => MyEndpoints.NamesAsync(db, keys, ct), ct))
            .Select(g => new FacetView(g.Key, g.Label, g.Count)).ToList();
        var ownName = await db.Set<ClashModel>().AsNoTracking().Where(m => m.Id == id).Select(m => m.Name).SingleAsync(ct);
        var modelFacet = (await KeyGroups.AllAsync(Without(KeyGroups.Model), KeyGroups.Model, db, partIds, null, order, keys => MyEndpoints.NamesAsync(db, keys, ct), ct))
            .Where(g => g.Key != ownName).Select(g => new FacetView(g.Key, g.Label, g.Count)).ToList();
        var byCategory = Without("category");
        var categoryFacet = (await byCategory.Select(c => new { c.Id, Value = c.CategoryA }).Union(byCategory.Select(c => new { c.Id, Value = c.CategoryB }))
                .GroupBy(x => x.Value).Select(g => new { g.Key, Count = g.Count() }).ToListAsync(ct))
            .OrderByDescending(c => c.Count).ThenBy(c => c.Key, StringComparer.CurrentCultureIgnoreCase).Select(c => new FacetView(c.Key, c.Key, c.Count)).ToList();

        return new ModelCollisionPage(total, mine, all - mine, items,
            new ModelFacets(pairFacet, levelFacet, statusFacet, partFacet, checkFacet, modelFacet, categoryFacet), fresh, newForMe, groupList);
    }

    /// <summary>
    ///     Страница с группировкой: строки выборки по группам <paramref name="by" />, внутри группы — «мне править», пара, уровень, №.
    ///     Группа строки — одна: коллизия нескольких проверок — в первой по матрице.
    /// </summary>
    private async Task<(List<Guid> Ids, Dictionary<Guid, (string Key, string Label)> Rows, List<KeyGroup> Groups)> GroupedAsync(
        IQueryable<ClashCollision> filtered, string by, string model, string? check, Guid[] partIds, Dictionary<string, int> pairIndex, string[] levelKeys,
        Dictionary<string, string> pairLabels, Dictionary<string, int> levelOrder, int page, int size, CancellationToken ct)
    {
        var rows = await filtered.Select(c => new
        {
            c.Id, c.PartId, c.Number, c.Assignee, c.ModelA, c.ModelB, c.DisciplinePair, c.LevelA, c.LevelB, c.Checks, c.SetsA, c.SetsB, c.DepthMm
        }).ToListAsync(ct);
        var configs = by is KeyGroups.Check or KeyGroups.SetPair ? await KeyGroups.ApprovedConfigsAsync(db, partIds, ct) : [];
        var checkOrder = new Dictionary<string, (int Index, string Label)>();
        foreach (var config in configs.Values)
        foreach (var c in KeyGroups.ChecksOf(config))
            checkOrder.TryAdd(c.Key, (checkOrder.Count, c.Label));
        var names = by == KeyGroups.Model
            ? await MyEndpoints.NamesAsync(db, rows.SelectMany(r => new[] { r.ModelA, r.ModelB }).Distinct().ToList(), ct)
            : [];
        var levelIndex = levelKeys.Select((k, i) => (k, i)).ToDictionary(x => x.k, x => x.i);

        string LevelOf(string? a, string? b) => a == b || b == null ? a ?? "" : a == null ? b : a + " / " + b;
        (string Key, string Label, int Order) GroupOf(Guid partId, string pair, string? levelA, string? levelB, string modelA, string modelB, string[] checks,
            Guid[] setsA, Guid[] setsB)
        {
            switch (by)
            {
                case KeyGroups.Pair:
                    return (pair, pairLabels.GetValueOrDefault(pair, pair), pairIndex.GetValueOrDefault(pair, int.MaxValue));
                case KeyGroups.Level:
                {
                    var level = LevelOf(levelA, levelB);
                    var key = level.Length == 0 ? CollisionLevel.None : level;
                    return (key, level.Length == 0 ? KeyGroups.NoLevel : level, levelOrder.GetValueOrDefault(key, int.MaxValue));
                }
                case KeyGroups.Model:
                {
                    var other = modelA == model ? modelB : modelA;
                    var name = names.GetValueOrDefault(other, other);
                    return (name, name, 0);
                }
                case KeyGroups.Check:
                {
                    var first = checks.Where(checkOrder.ContainsKey).OrderBy(k => checkOrder[k].Index).FirstOrDefault();
                    return first is null
                        ? (checks.FirstOrDefault() ?? "", checks.FirstOrDefault() ?? "—", int.MaxValue)
                        : (first, checkOrder[first].Label, checkOrder[first].Index);
                }
                default:
                {
                    var config = configs.GetValueOrDefault(partId);
                    var cell = config is null ? default : KeyGroups.ChecksOf(config).FirstOrDefault(c => c.Key == check);
                    if (config is null || cell.Key is null) return ("", "—", int.MaxValue);
                    var setPair = DraftResultEndpoints.SetPair(setsA, setsB, (cell.A, cell.B), config.Sets.ToDictionary(s => s.Id, s => s.GroupId));
                    var setNames = config.Sets.ToDictionary(s => s.Id, s => s.Name);
                    return (DraftResultEndpoints.SetPairKey(setPair),
                        $"{setNames.GetValueOrDefault(setPair.A, "?")} × {setNames.GetValueOrDefault(setPair.B, "?")}", 0);
                }
            }
        }

        var keyed = rows.Select(r => (Row: r, Group: GroupOf(r.PartId, r.DisciplinePair, r.LevelA, r.LevelB, r.ModelA, r.ModelB, r.Checks, r.SetsA, r.SetsB)))
            .ToList();
        var ordered = keyed
            .OrderBy(x => x.Group.Order).ThenBy(x => x.Group.Label, StringComparer.CurrentCultureIgnoreCase)
            .ThenByDescending(x => x.Row.Assignee == CollisionAssignee.Both || (x.Row.Assignee == CollisionAssignee.SideA && x.Row.ModelA == model)
                                   || (x.Row.Assignee == CollisionAssignee.SideB && x.Row.ModelB == model))
            .ThenBy(x => pairIndex.GetValueOrDefault(x.Row.DisciplinePair, int.MaxValue))
            .ThenBy(x => levelIndex.GetValueOrDefault(CollisionLevel.Composite(x.Row.DisciplinePair, LevelOf(x.Row.LevelA, x.Row.LevelB)), int.MaxValue))
            .ThenBy(x => x.Row.Number).ThenBy(x => x.Row.PartId)
            .ToList();
        var groups = ordered.GroupBy(x => x.Group.Key)
            .Select(g => new KeyGroup(g.Key, g.First().Group.Label, g.Count(), g.Max(x => x.Row.DepthMm))).ToList();
        var paged = ordered.Skip((Math.Max(1, page) - 1) * size).Take(size).ToList();
        return (paged.Select(x => x.Row.Id).ToList(), paged.ToDictionary(x => x.Row.Id, x => (x.Group.Key, x.Group.Label)), groups);
    }

    private static string SideOf(ClashCollision c, string model) => (c.ModelA == model, c.ModelB == model) switch
    {
        (true, true) => "AB",
        (true, false) => "A",
        _ => "B"
    };

    /// <summary>Правит сторона этой модели или обе. Обе стороны из модели — правит она при любом «кто правит».</summary>
    private static bool MineToFix(ClashCollision c, string model) =>
        c.Assignee == CollisionAssignee.Both
        || (c.Assignee == CollisionAssignee.SideA && c.ModelA == model)
        || (c.Assignee == CollisionAssignee.SideB && c.ModelB == model);
}
