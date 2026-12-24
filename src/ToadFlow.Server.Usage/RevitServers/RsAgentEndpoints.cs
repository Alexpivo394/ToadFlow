using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Agents;
using ToadFlow.Server.Auth;
using ToadFlow.Server.Data;
using ToadFlow.Server.Data.Entities;
using ToadFlow.Server.Events;

namespace ToadFlow.Server.Usage.RevitServers;

public static class RsAgentEndpoints
{
    /// <summary>Сущность событий: по ней открытые страницы веба обновляют список серверов.</summary>
    public const string Entity = "revit-servers";

    /// <summary>Наибольшее число записей в пачке.</summary>
    public const int MaxItems = 500;

    /// <summary>Маршруты самого агента: подключение по коду — без входа, данные — по ключу.</summary>
    public static void MapRevitServerAgent(this IEndpointRouteBuilder app)
    {
        var agent = app.MapGroup("/api/revit-server-agent");
        agent.MapPost("/register", RegisterAsync).AllowAnonymous().RequireRateLimiting(AuthRateLimits.Agents);
        agent.MapPost("/check-code", CheckCodeAsync).AllowAnonymous().RequireRateLimiting(AuthRateLimits.Agents);
        agent.MapPost("/events", EventsAsync).RequireAuthorization(RsAgentAuth.Policy);
    }

    /// <summary>Подключение и отключение серверов в вебе — только Администратор.</summary>
    public static void MapRevitServerAdmin(this RouteGroupBuilder usage)
    {
        var admin = usage.MapGroup("/servers").RequireAuthorization(Policies.Admin);
        admin.MapPost("/registration-codes", CreateCodeAsync);
        admin.MapPost("/{id:guid}/disable", DisableAsync);
        admin.MapDelete("/{id:guid}", DeleteAsync);
    }

    private static async Task<RegistrationCodeResponse> CreateCodeAsync(ToadFlowDb db, HttpContext http, TimeProvider time, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var code = new RsCode
        {
            Code = AgentCodes.New(AgentCodes.RevitServerPrefix), CreatedByUserId = http.User.UserId(), CreatedAt = now, ExpiresAt = now + AgentCodes.Lifetime
        };
        db.Add(code);
        await db.SaveChangesAsync(ct);
        return new RegistrationCodeResponse(code.Code, code.ExpiresAt);
    }

    private static async Task<(RsCode? Code, string? Error)> FindCodeAsync(string? text, ToadFlowDb db, DateTimeOffset now, CancellationToken ct)
    {
        var codeText = AgentCodes.Normalize(text);
        if (AgentCodes.WrongKind(codeText, AgentCodes.RevitServerPrefix) is { } wrong) return (null, wrong);
        var code = await db.Set<RsCode>().SingleOrDefaultAsync(c => c.Code == codeText, ct);
        return code is null || code.UsedAt is not null || code.ExpiresAt < now ? (null, AgentCodes.Invalid) : (code, null);
    }

    private static async Task<IResult> CheckCodeAsync(CheckCodeRequest request, ToadFlowDb db, TimeProvider time, CancellationToken ct) =>
        (await FindCodeAsync(request.Code, db, time.GetUtcNow(), ct)).Error is { } error ? Results.BadRequest(new { error }) : Results.NoContent();

    /// <summary>Машина, которая уже подключалась, получает новый ключ и продолжает свою историю; прежний ключ перестаёт действовать.</summary>
    private static async Task<IResult> RegisterAsync(RegisterAgentRequest request, ToadFlowDb db, TimeProvider time, IDomainEvents events, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var (code, error) = await FindCodeAsync(request.Code, db, now, ct);
        if (code is null) return Results.BadRequest(new { error });

        var name = string.IsNullOrWhiteSpace(request.MachineName) ? "без имени" : request.MachineName.Trim();
        if (name.Length > 100) name = name[..100];
        var nameKey = name.ToLowerInvariant();
        var key = AgentCodes.NewKey();
        var server = await db.Set<RsServer>().SingleOrDefaultAsync(s => s.NameKey == nameKey, ct);
        if (server is null) db.Add(server = new RsServer { Id = Guid.CreateVersion7(), NameKey = nameKey, RegisteredAt = now });
        server.Name = name;
        server.KeyHash = AgentAuthHandler.Hash(key);
        server.IsDisabled = false;
        code.UsedAt = now;
        code.UsedByServerId = server.Id;
        await db.SaveChangesAsync(ct);

        events.Publish(new CatalogChanged(new Actor(ActorKind.Agent, name), Entity, server.Id, $"Подключён сервер Revit {name}"));
        return Results.Ok(new RegisterAgentResponse(server.Id, key));
    }

    private static async Task<IResult> DisableAsync(Guid id, ToadFlowDb db, HttpContext http, IDomainEvents events, CancellationToken ct)
    {
        if (await db.Set<RsServer>().SingleOrDefaultAsync(s => s.Id == id, ct) is not { } server) return Results.NotFound();
        server.IsDisabled = true;
        await db.SaveChangesAsync(ct);
        events.Publish(new CatalogChanged(http.User.Actor(), Entity, id, $"Сервер Revit {server.Name} отключён"));
        return Results.NoContent();
    }

    /// <summary>Удаляет сервер вместе с накопленными данными.</summary>
    private static async Task<IResult> DeleteAsync(Guid id, ToadFlowDb db, HttpContext http, IDomainEvents events, CancellationToken ct)
    {
        if (await db.Set<RsServer>().SingleOrDefaultAsync(s => s.Id == id, ct) is not { } server) return Results.NotFound();
        if (!server.IsDisabled) return Results.Conflict(new { error = "Сначала отключите сервер" });
        db.Remove(server);
        await db.SaveChangesAsync(ct);
        events.Publish(new CatalogChanged(http.User.Actor(), Entity, id, $"Сервер Revit {server.Name} и его данные удалены"));
        return Results.NoContent();
    }

    private static async Task<IResult> EventsAsync(HttpContext http, RsIngest ingest, CancellationToken ct)
    {
        JsonDocument document;
        try
        {
            document = await JsonDocument.ParseAsync(http.Request.Body, cancellationToken: ct);
        }
        catch (JsonException)
        {
            return Results.BadRequest(new { error = "Тело запроса — не JSON" });
        }

        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
                return Results.BadRequest(new { error = "Нет списка записей items" });
            if (items.GetArrayLength() > MaxItems) return Results.BadRequest(new { error = $"В пачке больше {MaxItems} записей" });

            var version = root.TryGetProperty("agentVersion", out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";
            var serverId = Guid.Parse(http.User.FindFirstValue(ClaimTypes.NameIdentifier)!);
            return Results.Ok(await ingest.ApplyAsync(serverId, version, items.EnumerateArray().ToList(), ct));
        }
    }
}
