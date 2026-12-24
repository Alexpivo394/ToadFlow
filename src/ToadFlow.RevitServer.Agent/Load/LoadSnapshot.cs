namespace ToadFlow.RevitServer.Agent.Load;

/// <summary>Сырые счётчики диска Windows. Задержка — отношение приростов: готовое число WMI округляет до нуля.</summary>
/// <param name="TransferTime">Время операций, 32 бита: раз в несколько минут начинается сначала.</param>
/// <param name="Transfers">Число операций, 32 бита.</param>
/// <param name="Frequency">Тиков <paramref name="TransferTime" /> в секунде.</param>
public sealed record DiskCounters(string Drive, uint TransferTime, uint Transfers, ulong Frequency, int Queue, long TotalBytes, long FreeBytes);

/// <summary>Показания машины в один момент; время процессора и сеть — нарастающим итогом.</summary>
public sealed record LoadSnapshot(DateTimeOffset At, ulong CpuIdle, ulong CpuTotal, int RamUsedMb, int W3wpMb, long NetIn, long NetOut, IReadOnlyList<DiskCounters> Disks);

public static class LoadMath
{
    /// <summary>Загрузка процессора между показаниями, %; null — счётчик не двинулся или пошёл назад.</summary>
    public static double? Cpu(LoadSnapshot from, LoadSnapshot to)
    {
        if (to.CpuTotal <= from.CpuTotal || to.CpuIdle < from.CpuIdle) return null;
        var idle = (double)(to.CpuIdle - from.CpuIdle) / (to.CpuTotal - from.CpuTotal);
        return Math.Round(Math.Clamp(100 * (1 - idle), 0, 100), 1);
    }

    /// <summary>Средняя задержка операции, мс. Операций не было — 0: диск простаивал, а не «нет данных».</summary>
    public static double? LatencyMs(DiskCounters from, DiskCounters to)
    {
        if (to.Frequency == 0) return null;
        // Вычитание по модулю 2³²: счётчик, перешедший через ноль, даёт верный прирост.
        var transfers = unchecked(to.Transfers - from.Transfers);
        var time = unchecked(to.TransferTime - from.TransferTime);
        return transfers == 0 ? 0 : Math.Round(time * 1000.0 / to.Frequency / transfers, 2);
    }

    /// <summary>Байт в секунду; счётчик обнулился (сетевую карту переподключили) — null.</summary>
    public static long? PerSecond(long from, long to, TimeSpan time) => to < from || time <= TimeSpan.Zero ? null : (long)((to - from) / time.TotalSeconds);
}
