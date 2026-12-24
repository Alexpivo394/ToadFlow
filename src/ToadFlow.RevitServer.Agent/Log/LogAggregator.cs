using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ToadFlow.RevitServer.Agent.Log;

/// <summary>Операция этой машины с этой моделью закончилась тогда-то: после перечитывания лога её хвост не станет новой операцией.</summary>
public sealed record ClosedOperation(string Machine, Guid Model, DateTime Until);

/// <summary>
///     Из вызовов и ошибок — записи для сервера: минуты, операции людей, замирания, ошибки. Правила выведены из полных логов двух серверов
///     (спецификация, раздел «Лог»).
/// </summary>
/// <param name="serverName">Входит в <c>id</c> операций: копия модели на другом сервере даёт свои.</param>
/// <param name="source">Из какого лога ошибки: <c>ModelService</c>, <c>AdminService</c>, <c>AdminRESTService</c>.</param>
public sealed class LogAggregator(int year, string serverName, string source, TimeZoneInfo zone)
{
    /// <summary>Пауза, закрывающая операцию: при более длинной склеиваются разные действия человека.</summary>
    public static readonly TimeSpan Gap = TimeSpan.FromSeconds(60);

    /// <summary>Вызов дольше этого — замирание; скачивание короче — только в минутных итогах.</summary>
    public static readonly TimeSpan Slow = TimeSpan.FromSeconds(5);

    /// <summary>Revit зовёт их сам, пока модель открыта: в операцию человека не входят.</summary>
    private static readonly HashSet<string> Background =
        ["readAllPermissionsUpdates_Stream", "checkoutElements", "LocateModel", "IdentifyModel", "ListSubFoldersAndModels"];

    private static readonly HashSet<string> Transfer = ["DownloadFile", "ReadData", "GetSize", "LockData", "UnlockData"];
    private static readonly HashSet<string> Files = ["DownloadFile", "ReadData"];
    private const string Upload = "SynchronousUpload";

    private readonly Dictionary<(string Machine, Guid Model), Session> _sessions = [];
    private readonly Dictionary<(string Machine, Guid Model), DateTime> _closed = [];
    private readonly Dictionary<Guid, List<Commit>> _commits = [];
    private readonly SortedDictionary<DateTime, Minute> _minutes = [];
    private List<JsonObject> _items = [];

    /// <summary>Самое раннее место, которое ещё понадобится: оттуда продолжать после перезапуска.</summary>
    public LogPosition? Needed
    {
        get
        {
            LogPosition? needed = null;
            foreach (var session in _sessions.Values) Take(session.Position);
            foreach (var minute in _minutes.Values) Take(minute.Position);
            return needed;

            void Take(LogPosition position) => needed = needed is { } known ? LogPosition.Min(known, position) : position;
        }
    }

    public IReadOnlyList<ClosedOperation> Closed => _closed.Select(c => new ClosedOperation(c.Key.Machine, c.Key.Model, c.Value)).ToList();

    public void Restore(IEnumerable<ClosedOperation> closed)
    {
        foreach (var operation in closed) _closed[(operation.Machine, operation.Model)] = operation.Until;
    }

    public List<JsonObject> TakeItems()
    {
        var items = _items;
        _items = [];
        return items;
    }

    public void Add(ServerCall call)
    {
        MinuteOf(call.EndedAt, call.Position).Add(call);
        if (call.Machine.Length == 0 || call.Model == Guid.Empty) return;

        var length = call.EndedAt - call.StartedAt;
        if (length > Slow && call.Method != Upload) Stall(call);
        if (!Background.Contains(call.Method)) Operate(call);
    }

    public void Add(ServerError error)
    {
        var minute = MinuteOf(error.At, error.Position);
        var (count, text) = minute.Errors.GetValueOrDefault(error.Kind);
        minute.Errors[error.Kind] = (count + 1, text ?? error.Text);
        if (error.Kind == "DataStorageModelLockBusyException") minute.LockBusy++;
    }

    /// <summary>Лог дочитан до этого времени: закрыть минуты и операции, к которым уже ничего не добавится.</summary>
    /// <param name="open">Незаконченные вызовы: операция с долгим вызовом ещё идёт, хотя её прошлый вызов был давно.</param>
    public void Advance(DateTime now, IReadOnlyCollection<ServerCall> open)
    {
        foreach (var at in _minutes.Keys.TakeWhile(at => at.AddMinutes(1) <= now).ToList())
        {
            Emit(at, _minutes[at]);
            _minutes.Remove(at);
        }

        foreach (var (key, session) in _sessions.Where(s => now - s.Value.EndedAt > Gap).ToList())
            if (!open.Any(c => c.Machine == key.Machine && c.Model == key.Model && !Background.Contains(c.Method)))
                Close(key, session);

        var old = now.AddHours(-2);
        foreach (var key in _closed.Where(c => c.Value < old).Select(c => c.Key).ToList()) _closed.Remove(key);
        foreach (var (model, commits) in _commits.ToList())
        {
            commits.RemoveAll(c => c.At < old);
            if (commits.Count == 0) _commits.Remove(model);
        }
    }

    /// <summary>Место в логе потеряно: незаконченное не досчитать, а выдать половину за целое нельзя.</summary>
    public void Reset()
    {
        _sessions.Clear();
        _minutes.Clear();
        _commits.Clear();
        _closed.Clear();
    }

    private void Operate(ServerCall call)
    {
        var key = (call.Machine, call.Model);
        if (_closed.TryGetValue(key, out var until) && call.StartedAt < until) return;

        var session = _sessions.GetValueOrDefault(key);
        if (session is not null && call.StartedAt - session.EndedAt > Gap)
        {
            Close(key, session);
            session = null;
        }

        var begins = call.Method is "BeginReadData" or "BeginWriteData";
        // Скачали файлы и начали работать с моделью: это уже другая операция.
        if (session is { Exchange: false } && begins)
        {
            Close(key, session);
            session = null;
        }

        if (session is null)
        {
            if (!begins && call.Method != Upload && !Transfer.Contains(call.Method)) return;
            session = _sessions[key] = new Session(call.Position, call.StartedAt) { Exchange = begins };
        }

        session.Add(call);
        switch (call.Method)
        {
            case "BeginWriteData":
                session.Writes = true;
                if (call.ReturnedNull) Redo(session, call);
                break;
            case "AbortWriteData":
                Redo(session, call);
                break;
            case "CommitWriteData":
                session.Committed = true;
                if (!_commits.TryGetValue(call.Model, out var commits)) _commits[call.Model] = commits = [];
                commits.Add(new Commit(call.EndedAt, call.Machine, call.User));
                break;
            case Upload:
                session.Uploads = true;
                break;
            case "RelinquishPermissions" when session.Committed:
                Close(key, session);
                break;
        }

        if (Files.Contains(call.Method)) session.Downloads = true;
    }

    /// <summary>Запись не прошла: модель успел изменить другой. Виновник — последняя чужая фиксация, пока шла эта операция.</summary>
    private void Redo(Session session, ServerCall call)
    {
        session.Redos++;
        session.RedoMs = (long)(call.EndedAt - session.StartedAt).TotalMilliseconds;
        session.Culprit = _commits.GetValueOrDefault(call.Model)?.LastOrDefault(c => c.Machine != call.Machine && c.At >= session.StartedAt && c.At <= call.EndedAt)
                          ?? session.Culprit;
    }

    private void Close((string Machine, Guid Model) key, Session session)
    {
        _sessions.Remove(key);
        _closed[key] = session.EndedAt;
        var kind = session switch
        {
            { Exchange: true, Writes: true } or { Committed: true } => "Sync",
            { Exchange: true } => "Reload",
            { Uploads: true } => "Upload",
            { Downloads: true } => "Download",
            _ => null
        };
        // Короткие чтения и скачивания — тысячи в день и никому не мешают: остаются в минутных итогах.
        if (kind is null || kind != "Sync" && session.EndedAt - session.StartedAt <= Slow) return;

        _items.Add(Operation(kind, session.StartedAt, session.EndedAt, session.ServerMs, session.Calls, session.User, key.Machine, key.Model,
            kind == "Sync" && !session.Committed ? "Abandoned" : "Succeeded", session));
    }

    private void Stall(ServerCall call) =>
        _items.Add(Operation("Stall", call.StartedAt, call.EndedAt, call.Ms, 1, call.User, call.Machine, call.Model, "Succeeded", null, call.Method));

    private JsonObject Operation(string kind, DateTime startedAt, DateTime endedAt, long serverMs, int calls, string user, string machine, Guid model, string outcome,
        Session? session, string? method = null) => new()
    {
        ["type"] = "operation",
        ["id"] = Id($"{serverName}|{year}|{kind}|{startedAt:O}|{machine}|{model}|{method}"),
        ["year"] = year,
        ["kind"] = kind,
        ["startedAt"] = Utc(startedAt),
        ["endedAt"] = Utc(endedAt),
        ["serverMs"] = serverMs,
        ["calls"] = calls,
        ["user"] = user,
        ["machine"] = machine,
        ["modelGuid"] = model,
        ["outcome"] = outcome,
        ["redos"] = session?.Redos ?? 0,
        ["redoMs"] = session?.RedoMs ?? 0,
        ["redoUser"] = session?.Culprit?.User,
        ["redoMachine"] = session?.Culprit?.Machine,
        ["method"] = method
    };

    /// <summary>Один и тот же вызов в логе — один <c>id</c>: повторное чтение не создаёт вторую операцию.</summary>
    private static Guid Id(string text) => new(SHA256.HashData(Encoding.UTF8.GetBytes(text)).AsSpan(0, 16));

    private DateTimeOffset Utc(DateTime local) => new DateTimeOffset(local, zone.GetUtcOffset(local)).ToUniversalTime();

    private Minute MinuteOf(DateTime at, LogPosition position)
    {
        var start = new DateTime(at.Ticks - at.Ticks % TimeSpan.TicksPerMinute);
        if (!_minutes.TryGetValue(start, out var minute)) _minutes[start] = minute = new Minute(position);
        minute.Position = LogPosition.Min(minute.Position, position);
        return minute;
    }

    private void Emit(DateTime at, Minute minute)
    {
        if (minute.Kinds.Count > 0)
        {
            var kinds = new JsonObject();
            foreach (var (method, kind) in minute.Kinds) kinds[method] = new JsonObject { ["n"] = kind.Count, ["ms"] = kind.Ms, ["max"] = kind.Max };
            _items.Add(new JsonObject
            {
                ["type"] = "calls",
                ["at"] = Utc(at),
                ["year"] = year,
                ["calls"] = minute.Kinds.Values.Sum(k => k.Count),
                ["callMs"] = minute.Kinds.Values.Sum(k => k.Ms),
                ["maxCallMs"] = minute.Kinds.Values.Max(k => k.Max),
                // Человек — это машина: имя в Revit люди меняют, у одной машины их бывает три.
                ["people"] = minute.Machines.Count,
                ["machines"] = minute.Machines.Count,
                ["models"] = minute.Models.Count,
                ["downloads"] = minute.Kinds.Where(k => Files.Contains(k.Key)).Sum(k => k.Value.Count),
                ["downloadMs"] = minute.Kinds.Where(k => Files.Contains(k.Key)).Sum(k => k.Value.Ms),
                ["lockBusy"] = minute.LockBusy,
                ["kinds"] = kinds
            });
        }

        foreach (var (kind, (count, text)) in minute.Errors)
            _items.Add(new JsonObject
            {
                ["type"] = "error", ["at"] = Utc(at), ["year"] = year, ["source"] = source, ["kind"] = kind, ["text"] = text, ["count"] = count
            });
    }

    private sealed record Commit(DateTime At, string Machine, string User);

    private sealed class Session(LogPosition position, DateTime startedAt)
    {
        public LogPosition Position { get; private set; } = position;
        public DateTime StartedAt { get; private set; } = startedAt;
        public DateTime EndedAt { get; private set; }
        public long ServerMs { get; private set; }
        public int Calls { get; private set; }
        public string User { get; private set; } = "";

        /// <summary>Обмен с моделью (чтение или запись изменений), а не просто файлы.</summary>
        public bool Exchange { get; init; }

        public bool Writes { get; set; }
        public bool Committed { get; set; }
        public bool Downloads { get; set; }
        public bool Uploads { get; set; }
        public int Redos { get; set; }
        public long RedoMs { get; set; }
        public Commit? Culprit { get; set; }

        public void Add(ServerCall call)
        {
            // Вызовы приходят по концу: долгий, начатый раньше, приходит позже короткого.
            if (call.StartedAt < StartedAt) StartedAt = call.StartedAt;
            if (call.EndedAt > EndedAt) EndedAt = call.EndedAt;
            Position = LogPosition.Min(Position, call.Position);
            ServerMs += call.Ms;
            Calls++;
            User = call.User;
        }
    }

    private sealed class Minute(LogPosition position)
    {
        public LogPosition Position { get; set; } = position;
        public Dictionary<string, Kind> Kinds { get; } = [];
        public HashSet<string> Machines { get; } = [];
        public HashSet<Guid> Models { get; } = [];
        public Dictionary<string, (int Count, string? Text)> Errors { get; } = [];
        public int LockBusy { get; set; }

        public void Add(ServerCall call)
        {
            ref var kind = ref CollectionsMarshal.GetValueRefOrAddDefault(Kinds, call.Method, out _);
            kind.Count++;
            kind.Ms += call.Ms;
            kind.Max = Math.Max(kind.Max, call.Ms);
            if (call.Machine.Length > 0) Machines.Add(call.Machine);
            if (call.Model != Guid.Empty) Models.Add(call.Model);
        }
    }

    private record struct Kind(int Count, long Ms, long Max);
}
