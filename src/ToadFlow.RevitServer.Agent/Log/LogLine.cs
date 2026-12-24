using System.Globalization;

namespace ToadFlow.RevitServer.Agent.Log;

/// <summary>Место строки в логе. <see cref="File" /> растёт с каждым открытым файлом: места из разных файлов сравнимы.</summary>
public readonly record struct LogPosition(int File, long Offset) : IComparable<LogPosition>
{
    public int CompareTo(LogPosition other) => File != other.File ? File.CompareTo(other.File) : Offset.CompareTo(other.Offset);

    public static LogPosition Min(LogPosition a, LogPosition b) => a.CompareTo(b) <= 0 ? a : b;
}

/// <summary>Строка лога Revit Server: <c>2026-12-24 19:55:16,988 INFO TID(74) LOGGER(ServerLogger) MSG(…)</c>. Время местное.</summary>
public readonly ref struct LogLine
{
    private const string TimeFormat = "yyyy-MM-dd HH:mm:ss,fff";

    public DateTime At { get; private init; }
    public int Thread { get; private init; }

    /// <summary>Всё после <c>MSG(</c>, с закрывающей скобкой на конце.</summary>
    public ReadOnlySpan<char> Message { get; private init; }

    public static bool TryParse(ReadOnlySpan<char> text, out LogLine line)
    {
        line = default;
        if (text.Length < TimeFormat.Length
            || !DateTime.TryParseExact(text[..TimeFormat.Length], TimeFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var at)) return false;

        var tid = text.IndexOf(" TID(", StringComparison.Ordinal);
        if (tid < 0) return false;
        var rest = text[(tid + 5)..];
        var close = rest.IndexOf(')');
        if (close < 0 || !int.TryParse(rest[..close], NumberStyles.None, CultureInfo.InvariantCulture, out var thread)) return false;

        var message = rest.IndexOf(" MSG(", StringComparison.Ordinal);
        if (message < 0) return false;
        line = new LogLine { At = at, Thread = thread, Message = rest[(message + 5)..] };
        return true;
    }
}
