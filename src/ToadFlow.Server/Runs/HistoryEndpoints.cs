using System.Linq.Expressions;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Contracts;
using ToadFlow.Server.Agents;
using ToadFlow.Server.Data;
using ToadFlow.Server.Data.Entities;
using ToadFlow.Server.Modules;
using ToadFlow.Server.Settings;

namespace ToadFlow.Server.Runs;

public sealed record RunCounts(int Succeeded, int Warning, int Failed, int Queued, int Running, int Cancelled, int Total);

public sealed record RunRow(
    Guid Id,
    Guid? ScheduleId,
    string? Module,
    string Name,
    DateTimeOffset CreatedAt,
    DateTimeOffset? StartedAt,
    DateTimeOffset? FinishedAt,
    RunState State,
    string? TriggeredBy,
    RunCounts Counts,
    double? DurationSeconds,
    string? Warning);

public sealed record JobRow(
    Guid Id,
    Guid RunId,
    string RunName,
    string ModuleKind,
    string ModelName,
    string ModelPath,
    JobStatus Status,
    int? RevitYear,
    bool RequiresNwc,
    Guid? AgentId,
    string? AgentName,
    int? Slot,
    int Attempt,
    int MaxAttempts,
    DateTimeOffset CreatedAt,
    DateTimeOffset? StartedAt,
    DateTimeOffset? FinishedAt,
    double? DurationSeconds,
    string? Note,
    JsonElement? Result,
    int? WaitingForRevit,
    bool CancelRequested);

public sealed record Page<T>(IReadOnlyList<T> Items, int Total);

public sealed record RunDetails(RunRow Run, IReadOnlyList<JobRow> Jobs);

public sealed record LogLineView(DateTimeOffset At, string Stage, string Text);

/// <summary>Фильтры истории — общие для запусков и вкладки «Все модели».</summary>
public sealed record HistoryFilter(
    DateTimeOffset? From,
    DateTimeOffset? To,
    Guid? ScheduleId,
    string? Module,
    JobStatus? Status,
    Guid? AgentId,
    string? Search,
    int? Page,
    int? PageSize,
    string? Sort = null,
    string? Dir = null)
{
    public int Skip => (Math.Max(Page ?? 1, 1) - 1) * Take;
    public int Take => Math.Clamp(PageSize ?? 50, 1, 200);

    /// <summary>Столбцы сортировки истории; по умолчанию — <c>created desc</c>.</summary>
    public static readonly string[] SortKeys = ["created", "started", "finished", "duration", "name", "status"];

    public bool Descending => (Dir ?? (Sort is null ? "desc" : "asc")) == "desc";

    /// <summary>Ошибка в sort или dir для ответа 400; null — всё в порядке.</summary>
    public string? SortError => Sort is not null && !SortKeys.Contains(Sort) ? $"Неизвестная сортировка «{Sort}». Допустимые: {string.Join(", ", SortKeys)}"
        : Dir is not null and not ("asc" or "desc") ? "Направление сортировки — asc или desc" : null;
}

public static class HistoryEndpoints
{
    public static void MapHistory(this RouteGroupBuilder api)
    {
        api.MapGet("/runs", async ([AsParameters] HistoryFilter filter, ToadFlowDb db, ModuleSet modules, TimeProvider time, HttpContext http) =>
        {
            if (filter.SortError is { } error) return Results.BadRequest(new { error });
            var query = FilterRuns(db, modules, filter, http.User);
            var total = await query.CountAsync();
            var runs = await SortRuns(query, filter).Skip(filter.Skip).Take(filter.Take).ToListAsync();
            return Results.Ok(new Page<RunRow>(await RowsAsync(db, runs, time.GetUtcNow()), total));
        });

        api.MapGet("/runs/{id:guid}", async (Guid id, ToadFlowDb db, AgentRegistry registry, TimeProvider time, ModuleSet modules, HttpContext http) =>
        {
            var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(r => r.Id == id);
            if (run is null) return Results.NotFound();
            if (!CanSeeRun(modules, http.User, run.ModuleName)) return Results.StatusCode(StatusCodes.Status403Forbidden);

            var jobs = await db.Jobs.AsNoTracking().Where(j => j.RunId == id).OrderBy(j => j.ModelName).ToListAsync();
            var row = (await RowsAsync(db, [run], time.GetUtcNow())).Single();
            return Results.Ok(new RunDetails(row, await JobRowsAsync(db, registry, jobs, new Dictionary<Guid, string> { [run.Id] = run.Name })));
        });

        api.MapGet("/jobs", async ([AsParameters] HistoryFilter filter, ToadFlowDb db, ModuleSet modules, AgentRegistry registry, HttpContext http) =>
        {
            if (filter.SortError is { } error) return Results.BadRequest(new { error });
            var query = FilterJobs(db, modules, filter, http.User);
            var total = await query.CountAsync();
            var jobs = await SortJobs(query, filter).Skip(filter.Skip).Take(filter.Take).ToListAsync();
            var runIds = jobs.Select(j => j.RunId).Distinct().ToList();
            var names = await db.Runs.Where(r => runIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, r => r.Name);
            return Results.Ok(new Page<JobRow>(await JobRowsAsync(db, registry, jobs, names), total));
        });

        api.MapGet("/jobs/{id:guid}/log", async (Guid id, ToadFlowDb db, ModuleSet modules, HttpContext http) =>
        {
            var kind = await db.Jobs.AsNoTracking().Where(j => j.Id == id).Select(j => j.ModuleKind).SingleOrDefaultAsync();
            if (kind is not null && !CanSeeKind(modules, http.User, kind)) return Results.StatusCode(StatusCodes.Status403Forbidden);
            return Results.Ok(await db.JobLogLines.AsNoTracking().Where(l => l.JobId == id).OrderBy(l => l.Id)
                .Select(l => new LogLineView(l.At, l.Stage, l.Text)).ToListAsync());
        });

        api.MapGet("/jobs/{id:guid}/log.txt", async (Guid id, ToadFlowDb db, ISettingsStore settings, ModuleSet modules, HttpContext http) =>
        {
            var job = await db.Jobs.AsNoTracking().SingleOrDefaultAsync(j => j.Id == id);
            if (job is null) return Results.NotFound();
            if (!CanSeeKind(modules, http.User, job.ModuleKind)) return Results.StatusCode(StatusCodes.Status403Forbidden);

            var timeZone = (await settings.GetAsync()).TimeZone;
            var lines = await db.JobLogLines.AsNoTracking().Where(l => l.JobId == id).OrderBy(l => l.Id).ToListAsync();
            var text = new StringBuilder();
            foreach (var line in lines)
                text.Append($"[{TimeZoneInfo.ConvertTime(line.At, timeZone):HH:mm:ss}] {line.Stage}: {line.Text}").Append("\r\n");
            if (job.Note is not null) text.Append($"Итог: {job.Status}, {job.Note}\r\n");

            var fileName = $"{Path.GetFileNameWithoutExtension(job.ModelName)}_{job.Id.ToString()[..8]}.log";
            return Results.File(Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(text.ToString())).ToArray(), "text/plain; charset=utf-8", fileName);
        });
    }

    private static IOrderedQueryable<T> By<T, TKey>(IQueryable<T> query, Expression<Func<T, TKey>> key, bool descending) =>
        descending ? query.OrderByDescending(key) : query.OrderBy(key);

    private static IOrderedQueryable<T> ThenBy<T, TKey>(IOrderedQueryable<T> query, Expression<Func<T, TKey>> key, bool descending) =>
        descending ? query.ThenByDescending(key) : query.ThenBy(key);

    /// <summary>Порядок запусков; пустые времена и длительность (ещё не начат, не закончен) — в конце при любом направлении.</summary>
    private static IOrderedQueryable<Run> SortRuns(IQueryable<Run> query, HistoryFilter filter)
    {
        var desc = filter.Descending;
        var sorted = (filter.Sort ?? "created") switch
        {
            "started" => ThenBy(query.OrderBy(r => r.StartedAt == null), r => r.StartedAt, desc),
            "finished" => ThenBy(query.OrderBy(r => r.FinishedAt == null), r => r.FinishedAt, desc),
            "duration" => ThenBy(query.OrderBy(r => r.StartedAt == null || r.FinishedAt == null), r => r.FinishedAt - r.StartedAt, desc),
            "name" => By(query, r => r.Name, desc),
            "status" => By(query, r => r.State, desc),
            _ => By(query, r => r.CreatedAt, desc)
        };
        return sorted.ThenByDescending(r => r.CreatedAt);
    }

    private static IOrderedQueryable<Job> SortJobs(IQueryable<Job> query, HistoryFilter filter)
    {
        var desc = filter.Descending;
        var sorted = (filter.Sort ?? "created") switch
        {
            "started" => ThenBy(query.OrderBy(j => j.StartedAt == null), j => j.StartedAt, desc),
            "finished" => ThenBy(query.OrderBy(j => j.FinishedAt == null), j => j.FinishedAt, desc),
            "duration" => ThenBy(query.OrderBy(j => j.StartedAt == null || j.FinishedAt == null), j => j.FinishedAt - j.StartedAt, desc),
            "name" => By(query, j => j.ModelName, desc),
            "status" => By(query, j => j.Status, desc),
            _ => By(query, j => j.CreatedAt, desc)
        };
        return sorted.ThenBy(j => j.ModelName);
    }

    /// <summary>Запуск модуля, который пользователь видит; запуск без модуля («Ферма») — не Наблюдателю.</summary>
    private static bool CanSeeRun(ModuleSet modules, ClaimsPrincipal user, string? module) =>
        module is null ? !ModuleSet.IsViewer(user) : !modules.IsEnabled(module) || modules.IsEnabledFor(module, user);

    /// <summary>Задание вида, который пользователь видит (вид неизвестного или выключенного модуля — как раньше, открыт).</summary>
    private static bool CanSeeKind(ModuleSet modules, ClaimsPrincipal user, string kind) =>
        modules.NameOfKind(kind) is not { } module || !modules.IsEnabled(module) || modules.IsEnabledFor(module, user);

    private static IQueryable<Run> FilterRuns(ToadFlowDb db, ModuleSet modules, HistoryFilter filter, ClaimsPrincipal user)
    {
        var query = db.Runs.AsNoTracking();
        // Модуль задан — только его запуски; не задан — запуски включённых модулей и те, что отнести не к чему («Ферма»).
        // Наблюдателю — без модулей, скрытых от него, и без «Фермы».
        if (filter.Module is { } module)
        {
            var only = modules.IsEnabledFor(module, user) ? module : null;
            query = query.Where(r => r.ModuleName != null && r.ModuleName == only);
        }
        else
        {
            var enabled = modules.EnabledFor(user).Select(m => m.Name).ToList();
            var farm = !ModuleSet.IsViewer(user);
            query = query.Where(r => (farm && r.ModuleName == null) || (r.ModuleName != null && enabled.Contains(r.ModuleName)));
        }

        if (filter.From is { } from) query = query.Where(r => r.CreatedAt >= from.ToUniversalTime());
        if (filter.To is { } to) query = query.Where(r => r.CreatedAt <= to.ToUniversalTime());
        if (filter.ScheduleId is { } scheduleId) query = query.Where(r => r.ScheduleId == scheduleId);
        if (filter.Status is { } status) query = query.Where(r => db.Jobs.Any(j => j.RunId == r.Id && j.Status == status));
        if (filter.AgentId is { } agentId) query = query.Where(r => db.Jobs.Any(j => j.RunId == r.Id && j.AgentId == agentId));
        if (!string.IsNullOrWhiteSpace(filter.Search))
        {
            var pattern = $"%{filter.Search.Trim()}%";
            query = query.Where(r => EF.Functions.ILike(r.Name, pattern) || db.Jobs.Any(j => j.RunId == r.Id && EF.Functions.ILike(j.ModelName, pattern)));
        }

        return query;
    }

    private static IQueryable<Job> FilterJobs(ToadFlowDb db, ModuleSet modules, HistoryFilter filter, ClaimsPrincipal user)
    {
        var query = db.Jobs.AsNoTracking();
        var kinds = filter.Module is { } module ? modules.IsEnabledFor(module, user) ? modules.KindsOf(module) : [] : modules.EnabledKindsFor(user);
        query = query.Where(j => kinds.Contains(j.ModuleKind));
        if (filter.From is { } from) query = query.Where(j => j.CreatedAt >= from.ToUniversalTime());
        if (filter.To is { } to) query = query.Where(j => j.CreatedAt <= to.ToUniversalTime());
        if (filter.ScheduleId is { } scheduleId) query = query.Where(j => db.Runs.Any(r => r.Id == j.RunId && r.ScheduleId == scheduleId));
        if (filter.Status is { } status) query = query.Where(j => j.Status == status);
        if (filter.AgentId is { } agentId) query = query.Where(j => j.AgentId == agentId);
        if (!string.IsNullOrWhiteSpace(filter.Search)) query = query.Where(j => EF.Functions.ILike(j.ModelName, $"%{filter.Search.Trim()}%"));
        return query;
    }

    private static async Task<List<RunRow>> RowsAsync(ToadFlowDb db, IReadOnlyList<Run> runs, DateTimeOffset now)
    {
        var ids = runs.Select(r => r.Id).ToList();
        var statuses = await db.Jobs.AsNoTracking().Where(j => ids.Contains(j.RunId)).Select(j => new { j.RunId, j.Status }).ToListAsync();
        var userIds = runs.Where(r => r.TriggeredByUserId != null).Select(r => r.TriggeredByUserId!.Value).Distinct().ToList();
        var users = await db.Users.AsNoTracking().Where(u => userIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName);

        return runs.Select(run =>
        {
            var mine = statuses.Where(s => s.RunId == run.Id).Select(s => s.Status).ToList();
            var counts = new RunCounts(Count(mine, JobStatus.Succeeded), Count(mine, JobStatus.Warning), Count(mine, JobStatus.Failed),
                Count(mine, JobStatus.Queued), Count(mine, JobStatus.Running), Count(mine, JobStatus.Cancelled), mine.Count);
            var duration = run.StartedAt is { } started ? ((run.FinishedAt ?? now) - started).TotalSeconds : (double?)null;
            var triggeredBy = run.TriggeredByUserId is { } userId ? users.GetValueOrDefault(userId, "удалённый пользователь") : null;
            return new RunRow(run.Id, run.ScheduleId, run.ModuleName, run.Name, run.CreatedAt, run.StartedAt, run.FinishedAt, run.State, triggeredBy, counts,
                duration, run.Warning);
        }).ToList();
    }

    private static async Task<List<JobRow>> JobRowsAsync(ToadFlowDb db, AgentRegistry registry, IReadOnlyList<Job> jobs, IReadOnlyDictionary<Guid, string> runNames)
    {
        var agents = await db.Agents.AsNoTracking().ToListAsync();
        var names = agents.ToDictionary(a => a.Id, a => a.MachineName);
        var serving = agents.Where(a => a.State == AgentState.Online && registry.IsConnected(a.Id)).ToList();

        return jobs.Select(job =>
        {
            int? waiting = null;
            if (job is { Status: JobStatus.Queued, RevitYear: { } year } && !serving.Any(a => CanServe(a, job, year))) waiting = year;

            JsonElement? result = null;
            if (job.ResultJson is { } json)
            {
                using var document = JsonDocument.Parse(json);
                result = document.RootElement.Clone();
            }

            var duration = job is { StartedAt: { } started, FinishedAt: { } finished } ? (finished - started).TotalSeconds : (double?)null;
            return new JobRow(job.Id, job.RunId, runNames.GetValueOrDefault(job.RunId, ""), job.ModuleKind, job.ModelName, job.ModelPath, job.Status,
                job.RevitYear, job.RequiresNwc, job.AgentId, job.AgentId is { } agentId ? names.GetValueOrDefault(agentId) : null, job.InstanceSlot,
                job.Attempt, job.MaxAttempts, job.CreatedAt, job.StartedAt, job.FinishedAt, duration, job.Note, result, waiting, job.CancelRequested);
        }).ToList();
    }

    private static bool CanServe(Agent agent, Job job, int year) =>
        agent.Limits.Any(l => l.Year == year && l.MaxInstances > 0)
        && (!job.RequiresNwc || agent.Revits.Any(r => r.Year == year && r.HasNwcExporter))
        && AgentCapabilities.CanRun(agent.AgentVersion, agent.Modules, job.ModuleKind);

    private static int Count(List<JobStatus> statuses, JobStatus status) => statuses.Count(s => s == status);
}
