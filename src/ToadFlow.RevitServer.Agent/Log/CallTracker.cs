namespace ToadFlow.RevitServer.Agent.Log;

/// <summary>Вызов сервера. Время — местное, как в логе.</summary>
public sealed class ServerCall
{
    public required LogPosition Position { get; init; }
    public required DateTime StartedAt { get; init; }
    public DateTime EndedAt { get; set; }
    public required string Method { get; init; }
    public string User { get; set; } = "";
    public string Machine { get; set; } = "";
    public Guid Model { get; set; }

    /// <summary>Вызов вернул <c>null</c>: у <c>BeginWriteData</c> — модель тем временем изменил другой человек.</summary>
    public bool ReturnedNull { get; set; }

    public long Ms => Math.Max(0, (long)(EndedAt - StartedAt).TotalMilliseconds);
}

public sealed record ServerError(LogPosition Position, DateTime At, string Kind, string? Text);

/// <summary>
///     Собирает вызовы из строк: начало и конец вызова — в одном потоке, человек, машина и модель — в строках между ними. Проверка
///     узла <c>IsHostNode</c> — треть лога и ничего не говорит: не считается.
/// </summary>
public sealed class CallTracker
{
    private const string Start = "BlockStart: ModelServiceImplementation.";
    private const string End = "BlockEnd: ModelServiceImplementation.";
    private const string Noise = "IsHostNode";

    /// <summary>Вызов без конца столько времени — сервер перезапустили: ждать его больше нечего, а место в логе он держит.</summary>
    private static readonly TimeSpan Lost = TimeSpan.FromMinutes(30);

    private readonly Dictionary<int, ServerCall> _open = [];
    private readonly Dictionary<string, string> _names = [];

    public IReadOnlyCollection<ServerCall> Open => _open.Values;

    /// <summary>Сколько строк подряд без единого вызова: в живом логе он встречается каждые несколько строк.</summary>
    public int LinesSinceCall { get; private set; }

    /// <summary>Законченный вызов, если строка его закончила.</summary>
    public ServerCall? Add(LogPosition position, in LogLine line, out ServerError? error)
    {
        error = null;
        LinesSinceCall++;
        var message = line.Message;

        if (message.StartsWith(Start, StringComparison.Ordinal))
        {
            LinesSinceCall = 0;
            _open.Remove(line.Thread);
            var name = Word(message[Start.Length..]);
            if (!name.SequenceEqual(Noise)) _open[line.Thread] = new ServerCall { Position = position, StartedAt = line.At, Method = Intern(name) };
            return null;
        }

        if (message.StartsWith(End, StringComparison.Ordinal))
        {
            if (!_open.TryGetValue(line.Thread, out var ended) || !Word(message[End.Length..]).SequenceEqual(ended.Method)) return null;
            _open.Remove(line.Thread);
            ended.EndedAt = line.At;
            return ended;
        }

        if (message.StartsWith("Exception: (", StringComparison.Ordinal)) error = Error(position, line.At, message["Exception: (".Length..]);
        if (!_open.TryGetValue(line.Thread, out var call)) return null;

        if (message.StartsWith("ReturnType", StringComparison.Ordinal))
            call.ReturnedNull |= message.Contains("ReturnValue = null", StringComparison.Ordinal);
        else if (call.Machine.Length == 0 && Between(message, "Machine Name: ", ",") is { Length: > 0 } machine)
        {
            call.Machine = Intern(machine);
            call.User = Intern(Between(message, "User Name: ", ","));
            if (Between(message, "Identity(GUID", ")") is var guid && Guid.TryParse(guid, out var model)) call.Model = model;
        }

        return null;
    }

    public void DropLost(DateTime now)
    {
        foreach (var (thread, _) in _open.Where(c => now - c.Value.StartedAt > Lost).ToList()) _open.Remove(thread);
    }

    public void Reset()
    {
        _open.Clear();
        LinesSinceCall = 0;
    }

    /// <summary>Обёртка <c>FaultException</c> повторяет ту же ошибку соседней строкой: считается только первая.</summary>
    private ServerError? Error(LogPosition position, DateTime at, ReadOnlySpan<char> text)
    {
        var stack = text.IndexOf(") StackTrace", StringComparison.Ordinal);
        if (stack >= 0) text = text[..stack];
        var comma = text.IndexOf(',');
        var kind = (comma < 0 ? text.TrimEnd(')') : text[..comma]).Trim();
        if (kind.IsEmpty || kind.StartsWith("FaultException", StringComparison.Ordinal)) return null;
        var details = comma < 0 ? default : text[(comma + 1)..].Trim();
        // «Exception of type … was thrown» — это отсутствие текста, а не текст
        return new ServerError(position, at, Intern(kind.Length > 100 ? kind[..100] : kind),
            details.IsEmpty || details.StartsWith("Exception of type", StringComparison.Ordinal) ? null : new string(details.Length > 500 ? details[..500] : details));
    }

    private static ReadOnlySpan<char> Word(ReadOnlySpan<char> text)
    {
        var length = 0;
        while (length < text.Length && (char.IsAsciiLetterOrDigit(text[length]) || text[length] == '_')) length++;
        return text[..length];
    }

    private static ReadOnlySpan<char> Between(ReadOnlySpan<char> text, string from, string to)
    {
        var start = text.IndexOf(from, StringComparison.Ordinal);
        if (start < 0) return default;
        text = text[(start + from.Length)..];
        var end = text.IndexOf(to, StringComparison.Ordinal);
        return end < 0 ? default : text[..end].Trim();
    }

    /// <summary>Имён десятки, строк миллионы: одна строка на имя вместо новой на каждый вызов.</summary>
    private string Intern(ReadOnlySpan<char> text)
    {
        var lookup = _names.GetAlternateLookup<ReadOnlySpan<char>>();
        if (lookup.TryGetValue(text, out var known)) return known;
        if (_names.Count > 10_000) _names.Clear();
        var value = new string(text);
        _names[value] = value;
        return value;
    }
}
