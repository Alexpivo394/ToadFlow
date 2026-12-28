using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ToadFlow.RevitServer.Agent.Models;

public sealed record ModelInfo(Guid Guid, long SizeBytes, DateTimeOffset? ModifiedAt);

public sealed record ModelVersion(DateTimeOffset At, long SizeBytes, string? Author);

/// <summary>Незавершённая операция Revit с моделью. Блокировка из админки — другое: <see cref="RestClient.AdminLocksAsync" />.</summary>
/// <param name="Options">Флаги Revit Server: 0 — не указано, 1 — чтение, 2 — запись, 128 — совместная.</param>
/// <param name="Type">0 — данные модели, 1 — права на элементы.</param>
public sealed record ModelLock(string Path, string? User, DateTimeOffset Since, int? Options, int? Type);

/// <summary>
///     REST самого Revit Server. Только чтение, по одному запросу и с паузой после каждого: ответ делает тот же процесс, что
///     обслуживает людей.
/// </summary>
/// <param name="pause">Пауза после запроса; не меньше, чем шёл сам запрос.</param>
public sealed partial class RestClient(HttpClient http, TimeSpan pause)
{
    private readonly SemaphoreSlim _one = new(1);

    public async Task<ModelInfo> InfoAsync(int year, string path, CancellationToken ct)
    {
        using var body = await GetAsync(year, path, "modelinfo", ct);
        var root = body.RootElement;
        return new ModelInfo(root.GetProperty("ModelGUID").GetGuid(), Size(root), Date(root, "DateModified"));
    }

    public async Task<List<ModelVersion>> HistoryAsync(int year, string path, CancellationToken ct)
    {
        using var body = await GetAsync(year, path, "history", ct);
        var versions = new List<ModelVersion>();
        if (body.RootElement.TryGetProperty("Items", out var items) && items.ValueKind == JsonValueKind.Array)
            foreach (var item in items.EnumerateArray())
                if (Date(item, "Date") is { } at)
                    versions.Add(new ModelVersion(at, Size(item), Text(item, "User")));
        return versions;
    }

    public async Task<List<ModelLock>> LocksAsync(int year, string path, CancellationToken ct)
    {
        using var body = await GetAsync(year, path, "directoryinfo", ct);
        var locks = new List<ModelLock>();
        if (body.RootElement.TryGetProperty("ModelLocksInProgress", out var items) && items.ValueKind == JsonValueKind.Array)
            foreach (var item in items.EnumerateArray())
                if (Date(item, "TimeStamp") is { } since)
                    locks.Add(new ModelLock((Text(item, "ModelPath") ?? path).Replace('\\', '/'), Text(item, "UserName"), since,
                        Code(item, "ModelLockOptions"), Code(item, "ModelLockType")));
        return locks;
    }

    /// <summary>Что заблокировано в админке Revit Server: пути моделей и папок. Кто и когда заблокировал, сервер не сообщает.</summary>
    public async Task<List<string>> AdminLocksAsync(int year, CancellationToken ct)
    {
        using var body = await GetAsync(year, "|", "descendent/locks", ct);
        return body.RootElement.TryGetProperty("Items", out var items) && items.ValueKind == JsonValueKind.Array
            ? items.EnumerateArray().Where(i => i.ValueKind == JsonValueKind.String).Select(i => i.GetString()!.Replace('\\', '/')).ToList()
            : [];
    }

    private async Task<JsonDocument> GetAsync(int year, string path, string command, CancellationToken ct)
    {
        await _one.WaitAsync(ct);
        var started = System.Diagnostics.Stopwatch.GetTimestamp();
        try
        {
            var address = $"http://localhost/RevitServerAdminRESTService{year}/AdminRESTService.svc/{Uri.EscapeDataString(path.Replace('/', '|'))}/{command}";
            using var request = new HttpRequestMessage(HttpMethod.Get, address);
            request.Headers.Add("User-Name", "ToadFlow");
            request.Headers.Add("User-Machine-Name", Environment.MachineName);
            request.Headers.Add("Operation-GUID", Guid.NewGuid().ToString());
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            response.EnsureSuccessStatusCode();
            await using var stream = await response.Content.ReadAsStreamAsync(ct);
            return await JsonDocument.ParseAsync(stream, cancellationToken: ct);
        }
        finally
        {
            try
            {
                var took = System.Diagnostics.Stopwatch.GetElapsedTime(started);
                if (pause > TimeSpan.Zero) await Task.Delay(took > pause ? took : pause, ct);
            }
            finally
            {
                _one.Release();
            }
        }
    }

    private static long Size(JsonElement item) => Number(item, "ModelSize") + Number(item, "SupportSize");

    private static long Number(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var number) ? number : 0;

    private static int? Code(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) && number >= 0 ? number : null;

    private static string? Text(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } text ? text : null;

    /// <summary><c>/Date(1740038251000)/</c>, иногда с поясом: <c>/Date(1740038251000+0300)/</c> — число всё равно в UTC.</summary>
    internal static DateTimeOffset? Date(JsonElement item, string name) =>
        Text(item, name) is { } text && DateText().Match(text) is { Success: true } match
                                     && long.TryParse(match.Groups[1].ValueSpan, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var ms)
                                     && ms is > -62135596800000 and < 253402300800000
            ? DateTimeOffset.FromUnixTimeMilliseconds(ms)
            : null;

    [GeneratedRegex(@"^/Date\((-?\d+)(?:[+-]\d{4})?\)/$")]
    private static partial Regex DateText();
}
