using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Server.Auth;
using ToadFlow.Server.Tests.Infrastructure;

namespace ToadFlow.Server.Tests;

/// <summary>Подключение агентов Revit Server: свои коды и ключи, отдельно от агентов фермы.</summary>
public class RevitServerAgentTests : ServerTest
{
    private sealed record CodeBody(string Code, DateTimeOffset ExpiresAt);

    private sealed record KeyBody(Guid AgentId, string Key);

    private sealed record ErrorBody(string Error);

    private async Task<string> CodeAsync(string path = "/api/usage/servers/registration-codes") =>
        (await (await (await AdminAsync()).PostAsync(path, null)).ReadJsonAsync<CodeBody>()).Code;

    private Task<HttpResponseMessage> RegisterAsync(string code, string machineName = "SRV-01") =>
        Server.CreateClient().PostJsonAsync("/api/revit-server-agent/register", new { code, machineName });

    private async Task<HttpStatusCode> SendAsync(KeyBody key)
    {
        var client = Server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Agent-Id", key.AgentId.ToString());
        client.DefaultRequestHeaders.Add("X-Agent-Key", key.Key);
        return (await client.PostJsonAsync("/api/revit-server-agent/events", new { version = 1, agentVersion = "3.9.0", items = Array.Empty<object>() })).StatusCode;
    }

    [Test]
    public async Task Register_ValidCode_ReturnsKey_CodeSingleUse()
    {
        var code = await CodeAsync();
        code.ShouldMatch("^RS-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$");

        var first = await RegisterAsync($" {code.ToLowerInvariant()} ");
        first.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await RegisterAsync(code, "SRV-02")).StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        (await SendAsync(await first.ReadJsonAsync<KeyBody>())).ShouldBe(HttpStatusCode.OK);
        (await SendAsync(new KeyBody(Guid.NewGuid(), "x"))).ShouldBe(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Register_SameMachineAgain_SameServer_OldKeyStops()
    {
        var first = await (await RegisterAsync(await CodeAsync())).ReadJsonAsync<KeyBody>();
        var second = await (await RegisterAsync(await CodeAsync(), "srv-01")).ReadJsonAsync<KeyBody>();

        second.AgentId.ShouldBe(first.AgentId);
        (await SendAsync(first)).ShouldBe(HttpStatusCode.Unauthorized);
        (await SendAsync(second)).ShouldBe(HttpStatusCode.OK);
    }

    [Test]
    public async Task CheckCode_DoesNotSpendCode()
    {
        foreach (var (codes, check) in new[]
                 {
                     ("/api/usage/servers/registration-codes", "/api/revit-server-agent/check-code"),
                     ("/api/agents/registration-codes", "/api/agents/check-code")
                 })
        {
            var code = await CodeAsync(codes);
            var anonymous = Server.CreateClient();
            (await anonymous.PostJsonAsync(check, new { code })).StatusCode.ShouldBe(HttpStatusCode.NoContent);
            (await anonymous.PostJsonAsync(check, new { code })).StatusCode.ShouldBe(HttpStatusCode.NoContent);
            (await anonymous.PostJsonAsync(check, new { code = code[..3] + "AAAA-AAAA" })).StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        }
    }

    [Test]
    public async Task WrongKindOfCode_ErrorNamesRightAgent()
    {
        var farm = await CodeAsync("/api/agents/registration-codes");
        var server = await CodeAsync();
        var anonymous = Server.CreateClient();

        foreach (var path in new[] { "register", "check-code" })
        {
            var wrong = await anonymous.PostJsonAsync($"/api/revit-server-agent/{path}", new { code = farm, machineName = "SRV-01" });
            wrong.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
            (await wrong.ReadJsonAsync<ErrorBody>()).Error.ShouldContain("агента фермы");
            wrong = await anonymous.PostJsonAsync($"/api/agents/{path}", new { code = server, machineName = "FARM-01" });
            wrong.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
            (await wrong.ReadJsonAsync<ErrorBody>()).Error.ShouldContain("агента Revit Server");
        }
    }

    [Test]
    public async Task RevitServerAgent_IsNotFarmAgent()
    {
        var key = await (await RegisterAsync(await CodeAsync())).ReadJsonAsync<KeyBody>();

        (await DbAsync(db => db.Agents.CountAsync())).ShouldBe(0);
        var client = Server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Agent-Id", key.AgentId.ToString());
        client.DefaultRequestHeaders.Add("X-Agent-Key", key.Key);
        (await client.PostAsync("/hubs/agent/negotiate?negotiateVersion=1", null)).StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Disabled_401_Deleted_401()
    {
        var admin = await AdminAsync();
        var key = await (await RegisterAsync(await CodeAsync())).ReadJsonAsync<KeyBody>();

        (await admin.PostAsync($"/api/usage/servers/{key.AgentId}/disable", null)).StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await SendAsync(key)).ShouldBe(HttpStatusCode.Unauthorized);
        (await admin.DeleteAsync($"/api/usage/servers/{key.AgentId}")).StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await SendAsync(key)).ShouldBe(HttpStatusCode.Unauthorized);
        (await admin.DeleteAsync($"/api/usage/servers/{key.AgentId}")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }

    [Test]
    public async Task Codes_OnlyAdmin()
    {
        (await (await ClientAsync(UserRole.Operator)).PostAsync("/api/usage/servers/registration-codes", null)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
    }
}

/// <summary>Частота попыток подключения агентов с одного адреса.</summary>
public class AgentRateLimitTests : ServerTest
{
    public AgentRateLimitTests() => Services = services => services.PostConfigure<AuthLimits>(limits => limits.AgentsPerMinute = 20);

    [Test]
    public async Task AgentCodes_RateLimited_20PerMinutePerIp_429()
    {
        var anonymous = Server.CreateClient();
        string[] paths = ["/api/agents/register", "/api/agents/check-code", "/api/revit-server-agent/register", "/api/revit-server-agent/check-code"];
        for (var i = 0; i < 20; i++)
            (await anonymous.PostJsonAsync(paths[i % 4], new { code = "ZZ", machineName = "X" })).StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        foreach (var path in paths)
            (await anonymous.PostJsonAsync(path, new { code = "ZZ", machineName = "X" })).StatusCode.ShouldBe(HttpStatusCode.TooManyRequests);
    }
}
