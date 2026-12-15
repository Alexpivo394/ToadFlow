using System.Collections.Concurrent;

namespace ToadFlow.Server.Overview;

/// <summary>Плитка модуля и его строки «Требует внимания». Если что-то не посчиталось, расчёт не кешируется.</summary>
/// <param name="TileFailed">Плитка не посчиталась: вместо неё «нет данных».</param>
/// <param name="AttentionFailed">Строки внимания не посчитались: их нет.</param>
internal sealed record ModuleOverview(OverviewTile? Tile, IReadOnlyList<AttentionItem> Attention, bool TileFailed, bool AttentionFailed)
{
    public bool Failed => TileFailed || AttentionFailed;
}

/// <summary>
///     Плитки и строки внимания модулей не зависят от того, кто смотрит, а считаются дорого (у коллизий — по сотням тысяч строк).
///     Поэтому один расчёт на модуль отдаётся всем запросам «Обзора» <see cref="Lifetime" />, пока не придёт событие, меняющее данные
///     (<see cref="Invalidate" /> зовёт очередь событий). Сердцебиение агента и ход прогона коллизий кеш не сбрасывают: плиток они не
///     меняют, а приходят раз в несколько секунд. Одновременные запросы ждут один расчёт; он идёт в своей области служб и не
///     отменяется уходом отдельного запроса.
/// </summary>
public sealed class OverviewCache(IServiceScopeFactory scopes, TimeProvider time)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(30);

    /// <summary>Сколько ждать расчёта модуля, прежде чем бросить его.</summary>
    private static readonly TimeSpan Timeout = TimeSpan.FromMinutes(1);

    private readonly ConcurrentDictionary<string, Entry> _entries = new();
    private long _generation;

    private sealed record Entry(long Generation, DateTimeOffset At, Lazy<Task<ModuleOverview>> Value);

    /// <summary>События, которые плиток не меняют и приходят раз в несколько секунд: сердцебиение агента, ход прогона коллизий.</summary>
    internal static bool Ignores(Events.DomainEvent domainEvent) => domainEvent is Events.AgentStatusReceived || domainEvent.UiEntity == "clash-run-progress";

    /// <summary>Следующий запрос посчитает всё заново.</summary>
    public void Invalidate() => Interlocked.Increment(ref _generation);

    internal async Task<ModuleOverview> GetAsync(string module, Func<IServiceProvider, CancellationToken, Task<ModuleOverview>> compute, CancellationToken ct)
    {
        var generation = Interlocked.Read(ref _generation);
        var now = time.GetUtcNow();
        var entry = _entries.AddOrUpdate(module,
            _ => Create(generation, now, compute),
            (_, existing) => existing.Generation == generation && now - existing.At < Lifetime ? existing : Create(generation, now, compute));

        var result = await entry.Value.Value.WaitAsync(ct);
        if (result.Failed) _entries.TryRemove(new KeyValuePair<string, Entry>(module, entry));
        return result;
    }

    private Entry Create(long generation, DateTimeOffset at, Func<IServiceProvider, CancellationToken, Task<ModuleOverview>> compute) =>
        new(generation, at, new Lazy<Task<ModuleOverview>>(async () =>
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                using var timeout = new CancellationTokenSource(Timeout);
                return await compute(scope.ServiceProvider, timeout.Token);
            }
            catch (OperationCanceledException)
            {
                // Расчёт не уложился во время: как сбой модуля, следующий запрос попробует снова.
                return new ModuleOverview(null, [], true, true);
            }
        }));
}
