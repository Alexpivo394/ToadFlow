namespace ToadFlow.Server.Usage.RevitServers;

// Таблицы агентов Revit Server. Агенты фермы живут в своей таблице ядра: эти заданий не получают и в списки фермы не попадают.

/// <summary>Одноразовый код подключения агента Revit Server (<c>RS-XXXX-XXXX</c>).</summary>
public sealed class RsCode
{
    public string Code { get; set; } = "";
    public Guid CreatedByUserId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? UsedAt { get; set; }
    public Guid? UsedByServerId { get; set; }
}

/// <summary>Машина с Revit Server, на которой стоит агент: ключ и последнее присланное состояние.</summary>
public sealed class RsServer
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";

    /// <summary>Имя машины в нижнем регистре; одно на таблицу: повторная установка продолжает историю.</summary>
    public string NameKey { get; set; } = "";

    public string KeyHash { get; set; } = "";
    public bool IsDisabled { get; set; }
    public DateTimeOffset RegisteredAt { get; set; }

    /// <summary>Последняя пачка от агента; null — ещё не присылал.</summary>
    public DateTimeOffset? LastSeenAt { get; set; }

    public string AgentVersion { get; set; } = "";
    public string? Os { get; set; }
    public string? Cpu { get; set; }
    public int? Cores { get; set; }
    public int? RamMb { get; set; }

    /// <summary>Адреса машины: в пути модели сервер может быть назван по IP.</summary>
    public string[] Addresses { get; set; } = [];

    /// <summary>Годы Revit Server на машине.</summary>
    public int[] Years { get; set; } = [];

    public long? LogBytes { get; set; }
    public string DisksJson { get; set; } = "[]";
    public string ServicesJson { get; set; } = "[]";
    public string CollectorsJson { get; set; } = "[]";

    /// <summary>Когда присланы железо, службы и состояние сборщиков.</summary>
    public DateTimeOffset? InfoAt { get; set; }
}

/// <summary>
///     Показатели за минуту. <see cref="Year" /> 0 — нагрузка машины целиком, год — вызовы Revit Server этого года. Нет строки —
///     данных за минуту нет, это не ноль.
/// </summary>
public abstract class RsPoint
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public DateTimeOffset At { get; set; }

    public double? Cpu { get; set; }
    public double? CpuMax { get; set; }
    public int? RamUsedMb { get; set; }
    public int? W3wpMb { get; set; }

    /// <summary>Байт в секунду.</summary>
    public long? NetIn { get; set; }

    public long? NetOut { get; set; }

    /// <summary>Наибольшая средняя задержка среди дисков.</summary>
    public double? DiskLatencyMs { get; set; }

    public string? DisksJson { get; set; }

    public int? Calls { get; set; }
    public long? CallMs { get; set; }
    public int? MaxCallMs { get; set; }
    public int? People { get; set; }
    public int? Machines { get; set; }
    public int? Models { get; set; }
    public int? Downloads { get; set; }
    public long? DownloadMs { get; set; }
    public int? LockBusy { get; set; }
    public string? KindsJson { get; set; }
}

public sealed class RsMinute : RsPoint;

/// <summary>Свёртка минут за час: минуты живут 30 дней, часы — весь срок «Аналитики».</summary>
public sealed class RsHour : RsPoint;

/// <summary>Операция человека на сервере или замерший вызов.</summary>
public sealed class RsOperation
{
    public Guid Id { get; set; }
    public Guid ServerId { get; set; }
    public int Year { get; set; }

    /// <summary><c>Sync</c>, <c>Reload</c>, <c>Download</c>, <c>Upload</c> или <c>Stall</c>.</summary>
    public string Kind { get; set; } = "";

    public DateTimeOffset StartedAt { get; set; }
    public DateTimeOffset EndedAt { get; set; }

    /// <summary>Сколько из этого времени сервер выполнял вызовы операции.</summary>
    public long ServerMs { get; set; }

    public int Calls { get; set; }

    /// <summary>Имя пользователя Revit из лога: люди его меняют, поэтому человека ищут по машине.</summary>
    public string? UserName { get; set; }

    public string MachineKey { get; set; } = "";
    public string MachineName { get; set; } = "";
    public Guid ModelGuid { get; set; }

    /// <summary><c>Succeeded</c> или <c>Abandoned</c> (запись начата и не зафиксирована).</summary>
    public string Outcome { get; set; } = "";

    public int Redos { get; set; }
    public long RedoMs { get; set; }
    public string? RedoUserName { get; set; }
    public string? RedoMachineKey { get; set; }

    /// <summary>У <c>Stall</c> — какой вызов замер.</summary>
    public string? Method { get; set; }
}

/// <summary>Ошибки одного вида за минуту.</summary>
public sealed class RsError
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public string Source { get; set; } = "";
    public string Kind { get; set; } = "";
    public DateTimeOffset At { get; set; }
    public string? Text { get; set; }
    public int Count { get; set; }
}

public sealed class RsModelRow
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public Guid Guid { get; set; }

    /// <summary>Путь от корня моделей через <c>/</c>.</summary>
    public string Path { get; set; } = "";

    public string PathKey { get; set; } = "";
    public long SizeBytes { get; set; }
    public DateTimeOffset? ModifiedAt { get; set; }
    public DateTimeOffset SeenAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
}

/// <summary>Версии модели за местный день сервера.</summary>
public sealed class RsModelDay
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public Guid Guid { get; set; }
    public DateOnly Day { get; set; }
    public int Versions { get; set; }
    public long SizeBytes { get; set; }
    public string[] Authors { get; set; } = [];
}

/// <summary>Незавершённая операция Revit с моделью на момент последней проверки. Revit Server иногда забывает такую запись на часы; работать она не мешает.</summary>
public sealed class RsLock
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public string Path { get; set; } = "";
    public Guid? Guid { get; set; }
    public string? UserName { get; set; }

    /// <summary>Флаги Revit Server: 0 — не указано, 1 — чтение, 2 — запись, 128 — совместная. Агент 3.9.0 не присылает.</summary>
    public int? Options { get; set; }

    /// <summary>0 — данные модели, 1 — права на элементы.</summary>
    public int? LockType { get; set; }

    public DateTimeOffset Since { get; set; }
    public DateTimeOffset SeenAt { get; set; }
}

/// <summary>Модель или папка, заблокированная в админке Revit Server. Кто заблокировал, сервер не сообщает.</summary>
public sealed class RsAdminLock
{
    public Guid ServerId { get; set; }
    public int Year { get; set; }
    public string Path { get; set; } = "";

    /// <summary>Когда агент увидел её впервые: времени самой блокировки Revit Server не отдаёт.</summary>
    public DateTimeOffset Since { get; set; }

    public DateTimeOffset SeenAt { get; set; }
}
