namespace ToadFlow.Server.Overview;

/// <summary>Раз в 5 секунд снимает нагрузку машины сервера.</summary>
public sealed class ServerLoadSampler(IServerLoadSource source, ServerLoadHistory history, TimeProvider time, ILogger<ServerLoadSampler> logger)
    : BackgroundService
{
    private static readonly TimeSpan Period = TimeSpan.FromSeconds(5);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var failed = false;
        using var timer = new PeriodicTimer(Period, time);
        do
        {
            try
            {
                if (source.Read(time.GetUtcNow()) is not { } counters) return; // система показаний не отдаёт
                history.Add(counters);
                failed = false;
            }
            catch (Exception exception)
            {
                // Одна запись на череду неудач: иначе лог рос бы каждые 5 секунд.
                if (!failed) logger.LogWarning(exception, "Не удалось снять нагрузку сервера");
                failed = true;
            }
        } while (await timer.WaitForNextTickAsync(ct));
    }
}
