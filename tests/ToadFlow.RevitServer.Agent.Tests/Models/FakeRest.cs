using System.Net;
using ToadFlow.RevitServer.Agent.Models;

namespace ToadFlow.RevitServer.Agent.Tests.Models;

/// <summary>REST Revit Server из памяти; следит, чтобы запросы были только чтением и не шли одновременно.</summary>
public sealed class FakeRest : HttpMessageHandler
{
    private int _now;

    /// <summary>Блокировки из админки спрашивают у корня; без них настоящий сервер отвечает <c>null</c>.</summary>
    public Dictionary<string, string> Answers { get; } = new() { ["descendent/locks"] = """{"Path":"","DescendentHasLockContext":false,"Items":null}""" };
    public List<string> Asked { get; } = [];
    public List<string> Violations { get; } = [];
    public bool Down { get; set; }

    public RestClient Client => new(new HttpClient(this), TimeSpan.Zero);

    public void Model(string path, Guid guid, params (DateTimeOffset At, long Size, string User)[] versions)
    {
        Answers[$"{path}/modelinfo"] = $$"""{"ModelGUID":"{{guid}}","ModelSize":{{versions[^1].Size}},"SupportSize":5,"DateModified":"\/Date({{versions[^1].At.ToUnixTimeMilliseconds()}})\/"}""";
        Answers[$"{path}/history"] = "{\"Items\":[" + string.Join(",", versions.Select(v =>
            $$"""{"Date":"\/Date({{v.At.ToUnixTimeMilliseconds()}})\/","ModelSize":{{v.Size}},"SupportSize":5,"User":"{{v.User}}","OverwrittenByHistoryNumber":0}""")) + "]}";
        Lock(path, null);
    }

    public void Lock(string path, DateTimeOffset? since) => Answers[$"{path}/directoryinfo"] = since is null
        ? """{"ModelLocksInProgress":null}"""
        : $$"""{"ModelLocksInProgress":[{"Age":"PT3M","ModelLockOptions":131,"ModelLockType":0,"ModelPath":"{{path.Replace("/", "\\\\")}}","TimeStamp":"\/Date({{since.Value.ToUnixTimeMilliseconds()}})\/","UserName":"ivanov"}]}""";

    public void AdminLock(params string[] paths) => Answers["descendent/locks"] =
        "{\"Path\":\"\",\"DescendentHasLockContext\":false,\"Items\":[" + string.Join(",", paths.Select(p => $"\"{p.Replace("/", "\\\\")}\"")) + "]}";

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        if (Interlocked.Increment(ref _now) > 1) Violations.Add("одновременно");
        if (request.Method != HttpMethod.Get) Violations.Add(request.Method.ToString());
        if (!request.Headers.Contains("User-Name") || !request.Headers.Contains("User-Machine-Name") || !request.Headers.Contains("Operation-GUID")) Violations.Add("заголовки");
        try
        {
            await Task.Delay(2, ct);
        }
        finally
        {
            Interlocked.Decrement(ref _now); // запрос, отменённый остановкой службы, тоже закончен
        }

        if (Down) throw new HttpRequestException("соединение отклонено");
        var parts = request.RequestUri!.AbsoluteUri.Split('/');
        var key = Uri.UnescapeDataString(parts[^2]).Replace('|', '/') + "/" + parts[^1];
        lock (Asked) Asked.Add(key);
        return Answers.TryGetValue(key, out var body)
            ? new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body) }
            : new HttpResponseMessage(HttpStatusCode.NotFound);
    }
}
