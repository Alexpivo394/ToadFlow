using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Data;
using ToadFlow.Server.Usage.Query;

namespace ToadFlow.Server.Usage.RevitServers;

public sealed record RsDisk(string Drive, long TotalBytes, long FreeBytes);

/// <param name="Year">Год Revit Server; null — служба машины.</param>
public sealed record RsService(string Name, int? Year, bool Running);

/// <summary>Состояние сборщика на машине: что собирается и, если не собирается, почему.</summary>
public sealed record RsCollector(string Name, int? Year, bool Ok, string? Message);

public sealed record RsServerRow(Guid Id, string Name, int[] Years, bool Online, bool Disabled, DateTimeOffset? LastSeenAt, string AgentVersion, bool Outdated,
    int? PeopleNow, double? Cpu, double? DiskLatencyMs, IReadOnlyList<RsDisk> Disks, int Syncs);

public sealed record RsMethod(string Name, long Count, long TotalMs, long MaxMs);

/// <param name="SyncServerShare">Доля времени синхронизаций, когда сервер выполнял их вызовы; остальное — машина человека и сеть.</param>
public sealed record RsServerCard(RsServerRow Server, string? Os, string? Cpu, int? Cores, int? RamMb, long? LogBytes, DateTimeOffset? InfoAt,
    IReadOnlyList<RsService> Services, IReadOnlyList<RsCollector> Collectors, double? SyncMedianMs, double? SyncServerShare, int Redos, int Stalls, int Locks,
    IReadOnlyList<RsMethod> Methods);

/// <summary>Точка графика; null — данных за промежуток нет.</summary>
/// <param name="WaitMs">Сколько люди за это время ждали операций с моделями этого сервера (по данным ToadTools).</param>
public sealed record RsLoadPoint(DateTimeOffset At, double? Cpu, double? CpuMax, int? RamUsedMb, int? W3wpMb, long? NetIn, long? NetOut, double? DiskLatencyMs,
    int? Calls, int? People, long WaitMs);

public sealed record RsLoadView(int StepMinutes, IReadOnlyList<RsLoadPoint> Points);

/// <summary>Человек операции: учётка, если машину знает ToadTools, иначе — имя пользователя Revit из лога.</summary>
public sealed record RsPerson(Guid? Id, string Name);

public sealed record RsOperationView(Guid Id, string Kind, int Year, DateTimeOffset StartedAt, long DurationMs, long ServerMs, int Calls, RsPerson Person,
    UsageMachineRef Machine, Guid ModelGuid, string? ModelPath, string Outcome, int Redos, long RedoMs, RsPerson? RedoPerson, string? Method);

/// <param name="GrowthBytes">Изменение размера за период; null — версий с размером до или внутри периода нет.</param>
public sealed record RsModelView(Guid Guid, int Year, string Path, long SizeBytes, long? GrowthBytes, int Versions, int Syncs, IReadOnlyList<string> Authors,
    DateTimeOffset? ModifiedAt, DateTimeOffset? DeletedAt);

/// <param name="Admin">Заблокирована в админке Revit Server; иначе — незавершённая операция Revit.</param>
public sealed record RsLockView(int Year, string Path, bool Admin, string? User, int? Options, int? LockType, DateTimeOffset Since, DateTimeOffset SeenAt);

public sealed record RsErrorView(int Year, string Source, string Kind, int Count, DateTimeOffset LastAt, string? Text);

/// <summary>Чтение раздела «Серверы» — от Наблюдателя, как вся «Аналитика». Период — общий <c>from</c>–<c>to</c>.</summary>
public static class RsQueryEndpoints
{
    /// <summary>Агент присылает пачку раз в минуту: без трёх подряд сервер уже не на связи.</summary>
    public static readonly TimeSpan OnlineFor = TimeSpan.FromMinutes(3);

    public const int MaxOperations = 500;

    /// <summary>Точек на графике не больше: иначе их не различить на экране.</summary>
    private const int MaxPoints = 750;

    public static void MapRevitServers(this RouteGroupBuilder usage)
    {
        usage.MapGet("/servers", ListAsync);
        usage.MapGet("/servers/{id:guid}", CardAsync);
        usage.MapGet("/servers/{id:guid}/load", LoadAsync);
        usage.MapGet("/servers/{id:guid}/operations", OperationListAsync);
        usage.MapGet("/servers/{id:guid}/models", ModelsAsync);
        usage.MapGet("/servers/{id:guid}/locks", LocksAsync);
        usage.MapGet("/servers/{id:guid}/errors", ErrorsAsync);
        usage.MapRevitServerCase();
    }

    internal static List<T> Parse<T>(string json) => JsonSerializer.Deserialize<List<T>>(json, ToadFlowDb.Json) ?? [];

    /// <summary>Условие «операция <c>o</c> аналитики — с моделью сервера <c>s</c>»: в пути он назван коротким именем, полным именем или адресом.</summary>
    internal const string SameHost = "(split_part(o.server_host, '.', 1) = s.name_key OR o.server_host = ANY(s.addresses))";

    /// <summary>Кто работал на машине: учётка последней сессии ToadTools, начатой не позже операции (<c>{0}</c> — машина, <c>{1}</c> — время).</summary>
    internal static string PersonOf(string machine, string at) =>
        $"(SELECT x.user_id FROM usage_sessions x WHERE x.machine_key = {machine} AND x.started_at <= {at} ORDER BY x.started_at DESC LIMIT 1)";

    internal static RsPerson Person(Dictionary<Guid, string> people, Guid? id, string? login) =>
        id is { } user && people.TryGetValue(user, out var name) ? new RsPerson(user, name) : new RsPerson(null, login ?? "—");

    private static async Task<List<RsServerRow>> RowsAsync(UsageQuery query, UsageFilter filter, Guid? only, CancellationToken ct)
    {
        var db = query.Db;
        var servers = await db.Set<RsServer>().AsNoTracking().OrderBy(s => s.Name).ToListAsync(ct);
        var now = query.Now;
        var args = new UsageSql.Args { ["since"] = now.AddMinutes(-5), ["from"] = filter.FromUtc, ["to"] = filter.ToUtc };
        var current = (await UsageSql.QueryAsync(db, """
            SELECT server_id, sum(people)::int, max(cpu), max(latency) FROM (
                SELECT server_id, year, max(people) AS people, (array_agg(cpu ORDER BY at DESC))[1] AS cpu,
                       (array_agg(disk_latency_ms ORDER BY at DESC))[1] AS latency
                FROM usage_rs_minutes WHERE at >= @since GROUP BY server_id, year) y GROUP BY server_id
            """, args, r => (Id: r.GetGuid(0), People: r.NullableInt(1), Cpu: r.NullableDouble(2), Latency: r.NullableDouble(3)), ct)).ToDictionary(r => r.Id);
        var syncs = (await UsageSql.QueryAsync(db, """
            SELECT server_id, count(*)::int FROM usage_rs_operations
            WHERE kind = 'Sync' AND outcome = 'Succeeded' AND started_at >= @from AND started_at < @to GROUP BY server_id
            """, args, r => (Id: r.GetGuid(0), Count: r.Int(1)), ct)).ToDictionary(r => r.Id, r => r.Count);
        var newest = servers.Select(s => VersionOf(s.AgentVersion)).DefaultIfEmpty(new Version(0, 0)).Max()!;

        return servers.Where(s => only is null || s.Id == only).Select(s =>
        {
            var online = !s.IsDisabled && s.LastSeenAt is { } seen && now - seen < OnlineFor;
            var live = online ? current.GetValueOrDefault(s.Id) : default;
            return new RsServerRow(s.Id, s.Name, s.Years, online, s.IsDisabled, s.LastSeenAt, s.AgentVersion,
                s.AgentVersion.Length > 0 && VersionOf(s.AgentVersion) < newest, live.People, live.Cpu, live.Latency, Parse<RsDisk>(s.DisksJson),
                syncs.GetValueOrDefault(s.Id));
        }).ToList();
    }

    private static Version VersionOf(string text) => Version.TryParse(text.Split('-', '+')[0], out var version) ? version : new Version(0, 0);

    private static async Task<List<RsServerRow>> ListAsync(HttpRequest request, UsageQuery query, CancellationToken ct) =>
        await RowsAsync(query, await query.FilterAsync(request, ct), null, ct);

    private static async Task<IResult> CardAsync(Guid id, HttpRequest request, UsageQuery query, CancellationToken ct)
    {
        var db = query.Db;
        var filter = await query.FilterAsync(request, ct);
        if (await db.Set<RsServer>().AsNoTracking().SingleOrDefaultAsync(s => s.Id == id, ct) is not { } server) return Results.NotFound();
        var row = (await RowsAsync(query, filter, id, ct)).Single();
        var args = new UsageSql.Args { ["id"] = id, ["from"] = filter.FromUtc, ["to"] = filter.ToUtc };

        var sync = (await UsageSql.QueryAsync(db, """
            SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at) * 1000) FILTER (WHERE kind = 'Sync' AND outcome = 'Succeeded'),
                   sum(server_ms) FILTER (WHERE kind = 'Sync') / nullif(sum(extract(epoch FROM ended_at - started_at) * 1000) FILTER (WHERE kind = 'Sync'), 0),
                   count(*) FILTER (WHERE redos > 0)::int, count(*) FILTER (WHERE kind = 'Stall')::int
            FROM usage_rs_operations WHERE server_id = @id AND started_at >= @from AND started_at < @to
            """, args, r => (Median: r.NullableDouble(0), Share: r.NullableDouble(1), Redos: r.Int(2), Stalls: r.Int(3)), ct)).Single();
        var methods = await UsageSql.QueryAsync(db, """
            SELECT e.key, sum((e.value->>'n')::bigint)::bigint, sum((e.value->>'ms')::bigint)::bigint, max((e.value->>'max')::bigint)::bigint
            FROM usage_rs_hours h, jsonb_each(h.kinds) e WHERE h.server_id = @id AND h.year > 0 AND h.at >= @from AND h.at < @to
            GROUP BY e.key ORDER BY 3 DESC
            """, args, r => new RsMethod(r.GetString(0), r.Long(1), r.Long(2), r.Long(3)), ct);
        var locks = await db.Set<RsAdminLock>().CountAsync(l => l.ServerId == id, ct);

        return Results.Ok(new RsServerCard(row, server.Os, server.Cpu, server.Cores, server.RamMb, server.LogBytes, server.InfoAt, Parse<RsService>(server.ServicesJson),
            Parse<RsCollector>(server.CollectorsJson), sync.Median, sync.Share, sync.Redos, sync.Stalls, locks, methods));
    }

    /// <summary>Короткий период — из минут, длинный — из часов: минуты живут 30 дней.</summary>
    private static async Task<IResult> LoadAsync(Guid id, HttpRequest request, UsageQuery query, CancellationToken ct)
    {
        var db = query.Db;
        var filter = await query.FilterAsync(request, ct);
        if (!await db.Set<RsServer>().AnyAsync(s => s.Id == id, ct)) return Results.NotFound();
        var minutes = filter.Days <= 2 && filter.FromUtc > query.Now.AddDays(-(RsIngest.MinuteDays - 1));
        var step = minutes ? 5 : 60 * (int)Math.Ceiling(filter.Days * 24.0 / MaxPoints);
        var args = new UsageSql.Args { ["id"] = id, ["from"] = filter.FromUtc, ["to"] = filter.ToUtc, ["step"] = TimeSpan.FromMinutes(step) };

        var known = (await UsageSql.QueryAsync(db, $"""
            SELECT date_bin(@step, at, @from) AS bucket, avg(cpu), max(cpu_max), avg(ram_used_mb)::int, max(w3wp_mb), avg(net_in)::bigint, avg(net_out)::bigint,
                   avg(disk_latency_ms), sum(calls)::int, max(people)
            FROM {(minutes ? "usage_rs_minutes" : "usage_rs_hours")} WHERE server_id = @id AND at >= @from AND at < @to GROUP BY bucket
            """, args, r => new RsLoadPoint(r.GetFieldValue<DateTimeOffset>(0), r.NullableDouble(1), r.NullableDouble(2), r.NullableInt(3), r.NullableInt(4),
            r.NullableLong(5), r.NullableLong(6), r.NullableDouble(7), r.NullableInt(8), r.NullableInt(9), 0), ct)).ToDictionary(p => p.At);
        var waits = (await UsageSql.QueryAsync(db, $"""
            SELECT date_bin(@step, o.started_at, @from) AS bucket, sum(o.duration_ms)::bigint
            FROM usage_operations o JOIN usage_rs_servers s ON s.id = @id
            WHERE o.started_at >= @from AND o.started_at < @to AND o.kind <> 'Link' AND {SameHost} GROUP BY bucket
            """, args, r => (At: r.GetFieldValue<DateTimeOffset>(0), Ms: r.Long(1)), ct)).ToDictionary(w => w.At, w => w.Ms);

        // Пропуски отдаются пустыми точками: на графике «нет данных» — разрыв линии, а не ровная линия между соседями.
        var end = filter.ToUtc < query.Now ? filter.ToUtc : query.Now;
        var points = new List<RsLoadPoint>();
        for (var at = filter.FromUtc; at < end; at = at.AddMinutes(step))
            points.Add((known.GetValueOrDefault(at) ?? new RsLoadPoint(at, null, null, null, null, null, null, null, null, null, 0)) with
            {
                WaitMs = waits.GetValueOrDefault(at)
            });
        return Results.Ok(new RsLoadView(step, points));
    }

    internal static async Task<List<RsOperationView>> OperationsAsync(UsageQuery query, string where, string order, UsageSql.Args args, CancellationToken ct)
    {
        var rows = await UsageSql.QueryAsync(query.Db, $"""
            SELECT o.id, o.kind, o.year, o.started_at, extract(epoch FROM o.ended_at - o.started_at) * 1000, o.server_ms, o.calls, o.user_name, o.machine_key,
                   o.machine_name, o.model_guid, m.path, o.outcome, o.redos, o.redo_ms, o.redo_user_name, o.redo_machine_key, o.method,
                   {PersonOf("o.machine_key", "o.started_at")}, {PersonOf("o.redo_machine_key", "o.started_at")}
            FROM usage_rs_operations o
            LEFT JOIN usage_rs_models m ON m.server_id = o.server_id AND m.year = o.year AND m.guid = o.model_guid
            WHERE {where} ORDER BY {order} LIMIT {MaxOperations}
            """, args, r => new
        {
            Id = r.GetGuid(0), Kind = r.GetString(1), Year = r.Int(2), At = r.GetFieldValue<DateTimeOffset>(3), Duration = r.Long(4), Server = r.Long(5),
            Calls = r.Int(6), Login = r.NullableString(7), Machine = r.GetString(8), MachineName = r.GetString(9), Model = r.GetGuid(10), Path = r.NullableString(11),
            Outcome = r.GetString(12), Redos = r.Int(13), RedoMs = r.Long(14), RedoLogin = r.NullableString(15), RedoMachine = r.NullableString(16),
            Method = r.NullableString(17), User = r.IsDBNull(18) ? (Guid?)null : r.GetGuid(18), RedoUser = r.IsDBNull(19) ? (Guid?)null : r.GetGuid(19)
        }, ct);
        var people = await query.PeopleAsync(ct);
        return rows.Select(o => new RsOperationView(o.Id, o.Kind, o.Year, o.At, o.Duration, o.Server, o.Calls, Person(people, o.User, o.Login),
            new UsageMachineRef(o.Machine, o.MachineName), o.Model, o.Path, o.Outcome, o.Redos, o.RedoMs,
            o.Redos > 0 && (o.RedoLogin ?? o.RedoMachine) is not null ? Person(people, o.RedoUser, o.RedoLogin ?? o.RedoMachine) : null, o.Method)).ToList();
    }

    /// <summary><c>kind</c> — вид, <c>model</c> — GUID модели, <c>order=long</c> — сначала долгие, <c>redos=true</c> — только с переделкой.</summary>
    private static async Task<IReadOnlyList<RsOperationView>> OperationListAsync(Guid id, HttpRequest request, UsageQuery query, CancellationToken ct)
    {
        var filter = await query.FilterAsync(request, ct);
        var args = new UsageSql.Args { ["id"] = id, ["from"] = filter.FromUtc, ["to"] = filter.ToUtc };
        var where = "o.server_id = @id AND o.started_at >= @from AND o.started_at < @to";
        if (request.Query["kind"].ToString() is { Length: > 0 } kind)
        {
            where += " AND o.kind = @kind";
            args["kind"] = kind;
        }

        if (Guid.TryParse(request.Query["model"], out var model))
        {
            where += " AND o.model_guid = @model";
            args["model"] = model;
        }

        if (request.Query["redos"] == "true") where += " AND o.redos > 0";
        return await OperationsAsync(query, where, request.Query["order"] == "long" ? "o.ended_at - o.started_at DESC" : "o.started_at DESC", args, ct);
    }

    private static async Task<IReadOnlyList<RsModelView>> ModelsAsync(Guid id, HttpRequest request, UsageQuery query, CancellationToken ct)
    {
        var filter = await query.FilterAsync(request, ct);
        var args = new UsageSql.Args { ["id"] = id, ["from"] = filter.FromUtc, ["to"] = filter.ToUtc, ["dayFrom"] = filter.From, ["dayTo"] = filter.To };
        // Рост — от последнего размера до периода (нет такого — от первого внутри) до последнего внутри.
        return await UsageSql.QueryAsync(query.Db, """
            SELECT m.guid, m.year, m.path, m.size_bytes,
                   (SELECT d.size_bytes FROM usage_rs_model_days d WHERE d.server_id = m.server_id AND d.year = m.year AND d.guid = m.guid AND d.day <= @dayTo
                    ORDER BY d.day DESC LIMIT 1)
                   - coalesce((SELECT d.size_bytes FROM usage_rs_model_days d WHERE d.server_id = m.server_id AND d.year = m.year AND d.guid = m.guid AND d.day < @dayFrom
                               ORDER BY d.day DESC LIMIT 1),
                              (SELECT d.size_bytes FROM usage_rs_model_days d WHERE d.server_id = m.server_id AND d.year = m.year AND d.guid = m.guid AND d.day >= @dayFrom
                               ORDER BY d.day LIMIT 1)),
                   (SELECT coalesce(sum(d.versions), 0)::int FROM usage_rs_model_days d
                    WHERE d.server_id = m.server_id AND d.year = m.year AND d.guid = m.guid AND d.day BETWEEN @dayFrom AND @dayTo),
                   (SELECT count(*)::int FROM usage_rs_operations o WHERE o.server_id = m.server_id AND o.model_guid = m.guid AND o.year = m.year
                    AND o.kind = 'Sync' AND o.started_at >= @from AND o.started_at < @to),
                   ARRAY(SELECT DISTINCT unnest(d.authors) FROM usage_rs_model_days d
                         WHERE d.server_id = m.server_id AND d.year = m.year AND d.guid = m.guid AND d.day BETWEEN @dayFrom AND @dayTo ORDER BY 1),
                   m.modified_at, m.deleted_at
            FROM usage_rs_models m WHERE m.server_id = @id ORDER BY m.size_bytes DESC
            """, args, r => new RsModelView(r.GetGuid(0), r.Int(1), r.GetString(2), r.Long(3), r.NullableLong(4), r.Int(5), r.Int(6), r.GetFieldValue<string[]>(7),
            r.IsDBNull(8) ? null : r.GetFieldValue<DateTimeOffset>(8), r.IsDBNull(9) ? null : r.GetFieldValue<DateTimeOffset>(9)), ct);
    }

    private static async Task<IReadOnlyList<RsLockView>> LocksAsync(Guid id, UsageQuery query, CancellationToken ct)
    {
        var admin = await query.Db.Set<RsAdminLock>().AsNoTracking().Where(l => l.ServerId == id).OrderBy(l => l.Since)
            .Select(l => new RsLockView(l.Year, l.Path, true, null, null, null, l.Since, l.SeenAt)).ToListAsync(ct);
        var operations = await query.Db.Set<RsLock>().AsNoTracking().Where(l => l.ServerId == id).OrderBy(l => l.Since)
            .Select(l => new RsLockView(l.Year, l.Path, false, l.UserName, l.Options, l.LockType, l.Since, l.SeenAt)).ToListAsync(ct);
        return [.. admin, .. operations];
    }

    private static async Task<IReadOnlyList<RsErrorView>> ErrorsAsync(Guid id, HttpRequest request, UsageQuery query, CancellationToken ct)
    {
        var filter = await query.FilterAsync(request, ct);
        return await UsageSql.QueryAsync(query.Db, """
            SELECT year, source, kind, sum(count)::int, max(at), (array_agg(text ORDER BY at DESC) FILTER (WHERE text IS NOT NULL))[1]
            FROM usage_rs_errors WHERE server_id = @id AND at >= @from AND at < @to GROUP BY year, source, kind ORDER BY max(at) DESC
            """, new UsageSql.Args { ["id"] = id, ["from"] = filter.FromUtc, ["to"] = filter.ToUtc },
            r => new RsErrorView(r.Int(0), r.GetString(1), r.GetString(2), r.Int(3), r.GetFieldValue<DateTimeOffset>(4), r.NullableString(5)), ct);
    }
}
