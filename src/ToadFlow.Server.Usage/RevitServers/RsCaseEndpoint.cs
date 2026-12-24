using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Data;
using ToadFlow.Server.Usage.Data;
using ToadFlow.Server.Usage.Query;

namespace ToadFlow.Server.Usage.RevitServers;

public sealed record RsServerRef(Guid Id, string Name);

public sealed record RsCaseLoad(double? Cpu, double? CpuMax, double? DiskLatencyMs, int? People);

/// <summary>Что было на сервере во время ожидания человека.</summary>
/// <param name="State">
///     <c>NoServer</c> — модель не на Revit Server или на сервере нет агента; <c>NoData</c> — агент за это время ничего не прислал;
///     <c>NoOperation</c> — данные есть, но операции человека среди них нет; <c>Found</c>.
/// </param>
/// <param name="Others">Чужие синхронизации той же модели в это время.</param>
/// <param name="Reasons">
///     Выводы, самые весомые первыми: <c>Stall</c>, <c>Redo</c>, <c>ServerBusy</c>, <c>HighLoad</c>; <c>Elsewhere</c> — на сервере
///     причин нет, время прошло на машине или в сети. Пусто — причина не видна.
/// </param>
public sealed record RsCaseView(string State, RsServerRef? Server, RsOperationView? Operation, RsCaseLoad? Load, IReadOnlyList<RsOperationView> Stalls,
    IReadOnlyList<RsOperationView> Others, IReadOnlyList<string> Reasons);

/// <summary>Блок «Что было на сервере» в случае ожидания.</summary>
public static class RsCaseEndpoint
{
    /// <summary>Допуск на расхождение часов машины и сервера.</summary>
    private static readonly TimeSpan Slack = TimeSpan.FromMinutes(2);

    public const double HighCpu = 85;
    public const double HighDiskLatencyMs = 25;

    internal static void MapRevitServerCase(this RouteGroupBuilder usage) => usage.MapGet("/waits/cases/{id:guid}/server", CaseAsync);

    private static async Task<IResult> CaseAsync(Guid id, UsageQuery query, CancellationToken ct)
    {
        var db = query.Db;
        if (await db.Set<UsageOperation>().AsNoTracking().SingleOrDefaultAsync(o => o.Id == id, ct) is not { } wait) return Results.NotFound();

        var server = (await UsageSql.QueryAsync(db, $"""
            SELECT s.id, s.name FROM usage_rs_servers s, usage_operations o WHERE o.id = @id AND o.storage = 'RevitServer' AND {RsQueryEndpoints.SameHost} LIMIT 1
            """, new UsageSql.Args { ["id"] = id }, r => new RsServerRef(r.GetGuid(0), r.GetString(1)), ct)).FirstOrDefault();
        if (server is null) return Results.Ok(new RsCaseView("NoServer", null, null, null, [], [], []));

        var ended = wait.StartedAt.AddMilliseconds(wait.DurationMs);
        var args = new UsageSql.Args
        {
            ["server"] = server.Id, ["start"] = wait.StartedAt, ["end"] = ended, ["slackStart"] = wait.StartedAt - Slack, ["slackEnd"] = ended + Slack,
            ["machine"] = wait.MachineKey, ["path"] = PathOf(wait.ModelKey), ["kinds"] = ServerKinds(wait.Kind)
        };
        var load = (await UsageSql.QueryAsync(db, """
            SELECT avg(cpu), max(cpu_max), avg(disk_latency_ms), max(people), count(*)::int FROM usage_rs_minutes
            WHERE server_id = @server AND at > @start - interval '1 minute' AND at <= @end
            """, args, r => (View: new RsCaseLoad(r.NullableDouble(0), r.NullableDouble(1), r.NullableDouble(2), r.NullableInt(3)), Rows: r.Int(4)), ct)).Single();

        const string sameModel = """
            o.server_id = @server AND o.started_at <= @slackEnd AND o.ended_at >= @slackStart
            AND EXISTS (SELECT 1 FROM usage_rs_models x WHERE x.server_id = o.server_id AND x.year = o.year AND x.guid = o.model_guid AND x.path_key = @path)
            """;
        // Из нескольких подходящих — та, что дольше всего идёт одновременно с ожиданием.
        var operation = (await RsQueryEndpoints.OperationsAsync(query, sameModel + " AND o.machine_key = @machine AND o.kind = ANY(@kinds)",
            "LEAST(o.ended_at, @end) - GREATEST(o.started_at, @start) DESC", args, ct)).FirstOrDefault();
        var stalls = await RsQueryEndpoints.OperationsAsync(query,
            sameModel + " AND o.machine_key = @machine AND o.kind = 'Stall' AND o.started_at <= @end AND o.ended_at >= @start", "o.started_at", args, ct);
        var others = await RsQueryEndpoints.OperationsAsync(query,
            sameModel + " AND o.machine_key <> @machine AND o.kind = 'Sync' AND o.started_at <= @end AND o.ended_at >= @start", "o.started_at", args, ct);

        var state = operation is not null ? "Found" : load.Rows == 0 && stalls.Count == 0 ? "NoData" : "NoOperation";
        return Results.Ok(new RsCaseView(state, server, operation, load.Rows == 0 ? null : load.View, stalls, others, Reasons(state, operation, load.View, stalls)));
    }

    private static List<string> Reasons(string state, RsOperationView? operation, RsCaseLoad load, IReadOnlyList<RsOperationView> stalls)
    {
        var reasons = new List<string>();
        if (stalls.Count > 0) reasons.Add("Stall");
        if (operation is { Redos: > 0 }) reasons.Add("Redo");
        if (operation is { DurationMs: > 0 } && operation.ServerMs * 2 > operation.DurationMs) reasons.Add("ServerBusy");
        if (load.Cpu >= HighCpu || load.DiskLatencyMs >= HighDiskLatencyMs) reasons.Add("HighLoad");
        // «На машине или в сети» — только когда операция найдена и нагрузка за это время известна: иначе это была бы догадка.
        if (reasons.Count == 0 && state == "Found" && load is { Cpu: not null, DiskLatencyMs: not null }) reasons.Add("Elsewhere");
        return reasons;
    }

    /// <summary>Как операция человека выглядит на сервере: открытие и связь — это скачивание файлов модели.</summary>
    private static string[] ServerKinds(string kind) => kind switch
    {
        "Sync" or "Save" => ["Sync"],
        "Reload" => ["Reload", "Download"],
        _ => ["Download", "Reload"]
    };

    /// <summary><c>rsn://сервер/папка/модель.rvt</c> → <c>папка/модель.rvt</c>.</summary>
    internal static string PathOf(string modelKey)
    {
        const string scheme = "rsn://";
        if (!modelKey.StartsWith(scheme, StringComparison.Ordinal)) return modelKey;
        var slash = modelKey.IndexOf('/', scheme.Length);
        return slash < 0 ? "" : modelKey[(slash + 1)..].Trim('/');
    }
}
