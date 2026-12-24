using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Data;
using ToadFlow.Server.Data.Entities;

namespace ToadFlow.Server.Usage.Settings;

/// <param name="RetentionMonths">Сколько месяцев хранить данные. 13 — чтобы месяц сравнивался с тем же месяцем год назад.</param>
/// <param name="ServerSilentMinutes">Сколько минут без данных от сервера Revit — «Требует внимания».</param>
/// <param name="ServerLowDiskPercent">Мало места на диске сервера: свободно меньше этой доли…</param>
/// <param name="ServerLowDiskGb">…или меньше стольких гигабайт.</param>
/// <param name="ServerLockMinutes">Сколько минут модель может быть заблокирована, прежде чем это станет поводом посмотреть.</param>
public sealed record UsageSettings(int RetentionMonths = 13, int ServerSilentMinutes = 10, int ServerLowDiskPercent = 10, int ServerLowDiskGb = 10,
    int ServerLockMinutes = 30)
{
    public const int MinMonths = 1;
    public const int MaxMonths = 120;

    public IReadOnlyList<string> Validate()
    {
        var errors = new List<string>();
        if (RetentionMonths is < MinMonths or > MaxMonths) errors.Add($"Срок хранения — от {MinMonths} до {MaxMonths} месяцев");
        if (ServerSilentMinutes is < 3 or > 1440) errors.Add("Сервер не на связи — от 3 до 1440 минут");
        if (ServerLowDiskPercent is < 0 or > 90) errors.Add("Мало места — от 0 до 90 %");
        if (ServerLowDiskGb is < 0 or > 10_000) errors.Add("Мало места — от 0 до 10 000 ГБ");
        if (ServerLockMinutes is < 1 or > 10_080) errors.Add("Блокировка — от 1 до 10 080 минут");
        return errors;
    }
}

/// <summary>Настройки модуля «Аналитика» в общей таблице настроек (ключ <c>usage.settings</c>).</summary>
public sealed class UsageSettingsStore(ToadFlowDb db)
{
    public const string Key = "usage.settings";

    public async Task<UsageSettings> GetAsync(CancellationToken ct = default)
    {
        var row = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == Key, ct);
        return row is null ? new UsageSettings() : JsonSerializer.Deserialize<UsageSettings>(row.Value, ToadFlowDb.Json) ?? new UsageSettings();
    }

    public async Task SaveAsync(UsageSettings settings, CancellationToken ct = default)
    {
        var row = await db.Settings.SingleOrDefaultAsync(s => s.Key == Key, ct);
        if (row is null) db.Settings.Add(row = new Setting { Key = Key });
        row.Value = JsonSerializer.Serialize(settings, ToadFlowDb.Json);
        await db.SaveChangesAsync(ct);
    }
}
