using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Data;
using ToadFlow.Server.Overview;
using ToadFlow.Server.Usage.Settings;

namespace ToadFlow.Server.Usage.RevitServers;

/// <summary>Строки «Требует внимания» о серверах Revit. Отключённый сервер молчит.</summary>
internal static class RsAttention
{
    /// <summary>Вид ошибки повреждённой базы блокировок в логе Revit Server.</summary>
    private const string CorruptedLocks = "LockDBCorrupted";

    private static readonly TimeSpan CorruptedFor = TimeSpan.FromDays(1);

    public static async Task<IReadOnlyList<AttentionItem>> ListAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<ToadFlowDb>();
        var now = services.GetRequiredService<TimeProvider>().GetUtcNow();
        var settings = await services.GetRequiredService<UsageSettingsStore>().GetAsync(ct);
        var servers = await db.Set<RsServer>().AsNoTracking().Where(s => !s.IsDisabled).OrderBy(s => s.Name).ToListAsync(ct);
        if (servers.Count == 0) return [];

        var lockedBefore = now.AddMinutes(-settings.ServerLockMinutes);
        var locked = await db.Set<RsAdminLock>().AsNoTracking().Where(l => l.Since < lockedBefore).GroupBy(l => l.ServerId)
            .Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(g => g.Key, g => g.Count, ct);
        var corruptedAfter = now - CorruptedFor;
        var corrupted = await db.Set<RsError>().AsNoTracking().Where(e => e.At >= corruptedAfter && e.Kind.Contains(CorruptedLocks)).Select(e => e.ServerId).Distinct()
            .ToListAsync(ct);

        var items = new List<AttentionItem>();
        foreach (var server in servers)
        {
            var page = $"/usage/servers/{server.Id}";
            void Problem(string text, string tab) => items.Add(new AttentionItem(AttentionLevel.Problem, $"Сервер Revit {server.Name}: {text}", $"{page}?tab={tab}", "usage"));

            var silent = now - (server.LastSeenAt ?? server.RegisteredAt);
            if (silent > TimeSpan.FromMinutes(settings.ServerSilentMinutes))
            {
                // Остальное о молчащем сервере устарело: одна строка вместо четырёх.
                Problem($"нет данных {Russian.Duration(silent)}", "server");
                continue;
            }

            foreach (var service in RsQueryEndpoints.Parse<RsService>(server.ServicesJson).Where(s => !s.Running))
                Problem($"не работает {service.Name}{(service.Year is { } year ? $" {year}" : "")}", "server");
            foreach (var disk in RsQueryEndpoints.Parse<RsDisk>(server.DisksJson).Where(d => d.TotalBytes > 0
                         && (d.FreeBytes < d.TotalBytes / 100.0 * settings.ServerLowDiskPercent || d.FreeBytes < settings.ServerLowDiskGb * (1L << 30))))
                Problem($"на диске {disk.Drive} осталось {Russian.Gigabytes(disk.FreeBytes)}", "server");
            if (locked.GetValueOrDefault(server.Id) is > 0 and var count)
                Problem($"{count} {Russian.Plural(count, "модель заблокирована", "модели заблокированы", "моделей заблокировано")} в админке Revit Server дольше {settings.ServerLockMinutes} мин", "locks");
            if (corrupted.Contains(server.Id)) Problem("повреждена база блокировок", "errors");
        }

        return items;
    }
}
