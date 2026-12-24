using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using ToadFlow.Server.Agents;
using ToadFlow.Server.Data;

namespace ToadFlow.Server.Usage.RevitServers;

/// <summary>
///     Вход агента Revit Server по своему ключу (<c>X-Agent-Id</c>, <c>X-Agent-Key</c>). Схема отдельная от агентов фермы: ключ одного
///     вида к маршрутам другого не подходит. Отключённый агент не проходит.
/// </summary>
public sealed class RsAgentAuth(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder, ToadFlowDb db)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "RevitServerAgent";
    public const string Policy = "RevitServerAgent";

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var id = Request.Headers["X-Agent-Id"].FirstOrDefault();
        var key = Request.Headers["X-Agent-Key"].FirstOrDefault();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(key)) return AuthenticateResult.NoResult();
        if (!Guid.TryParse(id, out var serverId)) return AuthenticateResult.Fail("Неверный идентификатор агента");

        var server = await db.Set<RsServer>().AsNoTracking().Where(s => s.Id == serverId).Select(s => new { s.Name, s.KeyHash, s.IsDisabled })
            .SingleOrDefaultAsync(Context.RequestAborted);
        if (server is null || !CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(server.KeyHash), Encoding.ASCII.GetBytes(AgentAuthHandler.Hash(key))))
            return AuthenticateResult.Fail("Неверный ключ агента");
        if (server.IsDisabled) return AuthenticateResult.Fail("Агент отключён");

        var identity = new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, id), new Claim(ClaimTypes.Name, server.Name)], SchemeName);
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName));
    }
}
