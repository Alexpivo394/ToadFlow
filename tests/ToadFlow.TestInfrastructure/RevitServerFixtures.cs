using System.Text.Json;
using System.Text.Json.Nodes;

namespace ToadFlow.Server.Tests.Infrastructure;

/// <summary>Записи агента Revit Server для тестов; имена выдуманы.</summary>
public static class RevitServerFixtures
{
    public const string Server1 = "SRV-01";
    public static readonly Guid Model1 = Guid.Parse("11111111-1111-1111-1111-111111111111");
    public static readonly Guid Model2 = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private static JsonObject Node(object value) => JsonSerializer.SerializeToNode(value, TestJson.Options)!.AsObject();

    public static JsonObject ServerInfo(DateTimeOffset? at = null, int[]? years = null, object[]? disks = null, object[]? services = null, object[]? collectors = null,
        string[]? addresses = null) => Node(new
    {
        type = "server", at = at ?? DateTimeOffset.UtcNow, os = "Windows Server 2019", cpu = "Xeon", cores = 8, ramMb = 16384,
        addresses = addresses ?? ["10.0.0.5"], years = years ?? [2024], logBytes = 5_000_000_000L,
        disks = disks ?? [new { drive = "D:", totalBytes = 100L << 30, freeBytes = 40L << 30 }],
        services = services ?? [new { name = "AutoSync", year = 2024, running = true }],
        collectors = collectors ?? [new { name = "log", year = 2024, ok = true, message = (string?)null }]
    });

    public static JsonObject Load(DateTimeOffset at, double cpu = 20, double latencyMs = 3, double? cpuMax = null) => Node(new
    {
        type = "load", at, cpu, cpuMax, ramUsedMb = 8000, w3wpMb = 1500, netInBytes = 1000, netOutBytes = 2000,
        disks = new[] { new { drive = "D:", latencyMs, queue = 0.1, freeBytes = 40L << 30 } }
    });

    public static JsonObject Calls(DateTimeOffset at, int year = 2024, int calls = 100, int people = 5) => Node(new
    {
        type = "calls", at, year, calls, callMs = calls * 10, maxCallMs = 300, people, machines = people, models = 3, downloads = 2, downloadMs = 400, lockBusy = 1,
        kinds = new Dictionary<string, object> { ["DownloadFile"] = new { n = calls, ms = calls * 10, max = 300 } }
    });

    public static JsonObject ServerOperation(DateTimeOffset startedAt, double seconds, string kind = "Sync", Guid? id = null, Guid? model = null, string machine = "WS-01",
        string user = "ivanov", long serverMs = 1000, string outcome = "Succeeded", int redos = 0, long redoMs = 0, string? redoUser = null,
        string? redoMachine = null, string? method = null, int year = 2024) => Node(new
    {
        type = "operation", id = id ?? Guid.NewGuid(), year, kind, startedAt, endedAt = startedAt.AddSeconds(seconds), serverMs, calls = 40, user, machine,
        modelGuid = model ?? Model1, outcome, redos, redoMs, redoUser, redoMachine, method
    });

    public static JsonObject Error(DateTimeOffset at, string kind = "ModelMissingException", int count = 3) => Node(new
    {
        type = "error", at, year = 2024, source = "ModelService", kind, text = "нет модели", count
    });

    public static JsonObject Models(bool complete, params (Guid Guid, string Path)[] models) => Node(new
    {
        type = "models", at = DateTimeOffset.UtcNow, year = 2024, complete,
        models = models.Select(m => new { guid = m.Guid, path = m.Path, sizeBytes = 300L << 20, modifiedAt = DateTimeOffset.UtcNow.AddHours(-1) })
    });

    public static JsonObject ModelDay(DateOnly day, Guid? guid = null, int versions = 4, long sizeBytes = 200L << 20) => Node(new
    {
        type = "modelDay", year = 2024, guid = guid ?? Model1, day = day.ToString("yyyy-MM-dd"), versions, sizeBytes, authors = new[] { "ivanov", "petrova" }
    });

    public static JsonObject Locks(int year, params (string Path, DateTimeOffset Since)[] locks) => Node(new
    {
        type = "locks", at = DateTimeOffset.UtcNow, year, locks = locks.Select(l => new { guid = Model1, path = l.Path, user = "ivanov", since = l.Since, options = 131, lockType = 0 })
    });

    /// <summary>Снимок блокировок админки; операций в нём нет.</summary>
    public static JsonObject AdminLocks(int year, DateTimeOffset at, params string[] paths) => Node(new { type = "locks", at, year, locks = Array.Empty<object>(), adminLocks = paths });

    private sealed record CodeBody(string Code);

    private sealed record KeyBody(Guid AgentId, string Key);

    /// <summary>Подключает сервер и возвращает его id и клиент с ключом агента.</summary>
    public static async Task<(Guid Id, HttpClient Client)> ConnectServerAsync(ServerFactory server, HttpClient admin, string name = Server1)
    {
        var code = (await (await admin.PostAsync("/api/usage/servers/registration-codes", null)).ReadJsonAsync<CodeBody>()).Code;
        var client = server.CreateClient();
        var key = await (await client.PostJsonAsync("/api/revit-server-agent/register", new { code, machineName = name })).ReadJsonAsync<KeyBody>();
        client.DefaultRequestHeaders.Add("X-Agent-Id", key.AgentId.ToString());
        client.DefaultRequestHeaders.Add("X-Agent-Key", key.Key);
        return (key.AgentId, client);
    }

    public static async Task<UsageFixtures.IngestAnswer> SendServerAsync(HttpClient client, params JsonObject[] items)
    {
        var response = await client.PostJsonAsync("/api/revit-server-agent/events", new { version = 1, agentVersion = "3.9.0", items });
        response.EnsureSuccessStatusCode();
        return await response.ReadJsonAsync<UsageFixtures.IngestAnswer>();
    }
}
