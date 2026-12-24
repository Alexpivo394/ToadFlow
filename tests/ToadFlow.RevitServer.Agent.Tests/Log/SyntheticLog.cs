using System.Globalization;

namespace ToadFlow.RevitServer.Agent.Tests.Log;

/// <summary>Лог Revit Server из выдуманных имён — в том же виде, что пишет сервер.</summary>
public sealed class SyntheticLog
{
    public static readonly DateTime Start = new(2026, 12, 24, 12, 0, 0);
    public static readonly Guid Model = Guid.Parse("11111111-1111-1111-1111-111111111111");
    public static readonly Guid Other = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private readonly List<(DateTime At, int Order, string Text)> _lines = [];

    public IEnumerable<string> Lines => _lines.OrderBy(l => l.At).ThenBy(l => l.Order).Select(l => l.Text);

    public string Text => string.Concat(Lines.Select(l => l + "\r\n"));

    /// <param name="at">Секунд от <see cref="Start" />.</param>
    public SyntheticLog Call(double at, double seconds, string method, string machine = "WS-01", string user = "ivanov", Guid? model = null, int? thread = null,
        string result = "Boolean ReturnValue = True", string? exception = null)
    {
        var tid = thread ?? 1000 + _lines.Count;
        var token = $"ServiceModelSessionToken(Model Identity: ModelIdentity(GUID{model ?? Model}), Local Copy GUID: , ServiceSessionToken(User Name: {user}, " +
                    $"SSO_UserName: NoOne, Client's Machine Name: {machine}, Operation GUID: {Guid.NewGuid()}, Tenant GUID: ))";
        Line(at, tid, $"BlockStart: ModelServiceImplementation.{method}");
        // У скачивания человек назван не в Details, а в следующей строке — как в настоящем логе
        if (method == "DownloadFile")
        {
            Line(at, tid, "Details: FileDownloadMessageStream DownloadFile (message = FileDownloadRequestMessage)");
            Line(at, tid, $"Comment: ModelServiceImplementation.DownloadFile: {token}");
        }
        else Line(at, tid, $"Details: X {method} (sessionToken = {token})");
        if (exception is not null) Line(at + seconds, tid, $"Exception: ({exception}) StackTrace: [   at A.B()][   at C.D()]", "ERROR");
        Line(at + seconds, tid, $"ReturnType = {result}");
        Line(at + seconds, tid, $"BlockEnd: ModelServiceImplementation.{method}");
        return this;
    }

    public SyntheticLog Line(double at, int thread, string message, string level = "INFO")
    {
        var time = Start.AddSeconds(at);
        _lines.Add((time, _lines.Count, $"{time.ToString("yyyy-MM-dd HH:mm:ss,fff", CultureInfo.InvariantCulture)} {level} TID({thread}) LOGGER(ServerLogger) MSG({message})"));
        return this;
    }

    /// <summary>Обычная синхронизация длиной 20 с: чтение, запись, фиксация, освобождение прав.</summary>
    public SyntheticLog Sync(double at, string machine = "WS-01", string user = "ivanov", Guid? model = null) => this
        .Call(at, 1, "BeginReadData", machine, user, model)
        .Call(at + 5, 2, "BeginWriteData", machine, user, model)
        .Call(at + 10, 1, "WriteData", machine, user, model)
        .Call(at + 15, 1, "CommitWriteData", machine, user, model)
        .Call(at + 19, 1, "RelinquishPermissions", machine, user, model);
}
