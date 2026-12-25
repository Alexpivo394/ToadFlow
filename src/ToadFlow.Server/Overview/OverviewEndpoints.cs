using System.Security.Claims;
using ToadFlow.Contracts;
using ToadFlow.Server.Auth;
using ToadFlow.Server.Events;
using ToadFlow.Server.Modules;

namespace ToadFlow.Server.Overview;

/// <summary>
///     <c>GET /api/overview</c> — «Обзор»: что требует внимания, плитка на включённый модуль, сведения о сервере.
///     <c>GET /api/overview/server-load?range=hour|day</c> — нагрузка машины сервера из памяти, без базы; 204 — показаний нет.
///     <c>GET /api/server</c> — только сведения о сервере (страница «Сервер», с координатора).
/// </summary>
public static class OverviewEndpoints
{
    public static void MapOverview(this RouteGroupBuilder api)
    {
        api.MapGet("/overview", OverviewAsync);
        api.MapGet("/overview/server-load", ServerLoad);
        api.MapOverviewFeed();
        api.MapPost("/overview/attention/{module}/resolve", ResolveAsync).RequireAuthorization(Policies.Operator);
    }

    public static void MapServerStats(this RouteGroupBuilder staff) =>
        staff.MapGet("/server", (ServerStatsReader stats, CancellationToken ct) => stats.ReadAsync(ct));

    private static IResult ServerLoad(string? range, ServerLoadHistory history, TimeProvider time)
    {
        ServerLoadRange? parsed = range switch { null or "" or "hour" => ServerLoadRange.Hour, "day" => ServerLoadRange.Day, _ => null };
        if (parsed is not { } known) return Results.BadRequest(new { error = "range — hour или day" });
        return history.View(known, time.GetUtcNow()) is { } view ? Results.Ok(view) : Results.NoContent();
    }

    /// <summary>
    ///     «Решено» у строки ошибок модуля: ошибки до этого момента больше не считаются ни в «Требует внимания», ни в «Для вас»; новые
    ///     вернут строку. Примечание обязательно — кто и почему, видно в ленте и журнале.
    /// </summary>
    private static async Task<IResult> ResolveAsync(string module, ResolveRequest? request, ModuleSet modules, AttentionResolutions resolutions,
        IDomainEvents events, OverviewCache cache, TimeProvider time, HttpContext http, CancellationToken ct)
    {
        if (modules.Enabled.FirstOrDefault(m => m.Name == module) is not { } found) return Results.NotFound();
        var note = request?.Note?.Trim() ?? "";
        if (note.Length == 0) return Results.BadRequest(new { error = "Напишите, почему ошибки решены" });
        if (note.Length > ResolveRequest.MaxNote) return Results.BadRequest(new { error = $"Примечание длиннее {ResolveRequest.MaxNote} символов" });

        await resolutions.ResolveAsync(found.Name, time.GetUtcNow(), ct);
        cache.Invalidate();
        events.Publish(new AttentionResolved(http.User.Actor(), found.Title, note));
        return Results.NoContent();
    }

    private static async Task<OverviewView> OverviewAsync(CoreAttention core, ServerStatsReader stats, OverviewPulseReader pulse, ModuleSet modules,
        IEnumerable<IOverviewSource> sources, OverviewCache cache, HttpContext http, ILoggerFactory loggers, CancellationToken ct)
    {
        var logger = loggers.CreateLogger(typeof(OverviewEndpoints));
        // Модули, скрытые от Наблюдателя, ему не показываются: ни плиток, ни строк «Требует внимания».
        var visible = modules.EnabledFor(http.User).ToList();
        var enabled = sources.Where(s => visible.Any(m => m.Name == s.Module))
            .OrderBy(s => visible.FindIndex(m => m.Name == s.Module)).ToList();

        var attention = new List<AttentionItem>(await core.ListAsync(ct));
        var tiles = new List<OverviewTile>();
        // Модули считаются одновременно, каждый в своей области служб (свой DbContext); готовое берётся из кеша.
        var results = await Task.WhenAll(enabled.Select(source => cache.GetAsync(source.Module, (services, token) => ModuleAsync(source, services, logger, token), ct)));
        foreach (var (source, result) in enabled.Zip(results))
        {
            var module = modules.Enabled.First(m => m.Name == source.Module);
            if (result.Tile is { } tile) tiles.Add(tile);
            else if (result.TileFailed) tiles.Add(new OverviewTile(source.Module, "—", "нет данных", null, [], module.WebPath));
            attention.AddRange(result.Attention);
        }

        var rank = Rank(http.User);
        var hidden = modules.Enabled.Except(visible).Select(m => m.Name).ToHashSet();
        return new OverviewView(attention.Where(a => rank >= Rank(a.MinRole) && (a.Module is null || !hidden.Contains(a.Module))).ToList(), tiles, await stats.ReadAsync(ct),
            await pulse.ReadAsync(ct));
    }

    /// <summary>Плитка и строки внимания модуля; сбой одного не мешает другому и остальному «Обзору».</summary>
    private static async Task<ModuleOverview> ModuleAsync(IOverviewSource source, IServiceProvider services, ILogger logger, CancellationToken ct)
    {
        OverviewTile? tile = null;
        IReadOnlyList<AttentionItem> attention = [];
        bool tileFailed = false, attentionFailed = false;
        try
        {
            tile = await source.TileAsync(services, ct);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogError(exception, "Модуль {Module} не отдал плитку «Обзора»", source.Module);
            tileFailed = true;
        }

        try
        {
            attention = await source.AttentionAsync(services, ct);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogError(exception, "Модуль {Module} не отдал строки «Требует внимания»", source.Module);
            attentionFailed = true;
        }

        return new ModuleOverview(tile, attention, tileFailed, attentionFailed);
    }

    /// <summary>Старшинство для строк внимания: Наблюдатель &lt; Координатор &lt; Администратор; проектировщик «Обзор» не видит.</summary>
    private static int Rank(UserRole role) => role switch
    {
        UserRole.Admin => 2,
        UserRole.Operator => 1,
        UserRole.Viewer => 0,
        _ => -1
    };

    private static int Rank(ClaimsPrincipal user) =>
        user.IsInRole(nameof(UserRole.Admin)) ? 2 : user.IsInRole(nameof(UserRole.Operator)) ? 1 : user.IsInRole(nameof(UserRole.Viewer)) ? 0 : -1;
}
