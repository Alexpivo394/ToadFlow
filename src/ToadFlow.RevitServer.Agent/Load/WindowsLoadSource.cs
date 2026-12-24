using System.Diagnostics;
using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;

namespace ToadFlow.RevitServer.Agent.Load;

public interface ILoadSource
{
    LoadSnapshot Read(DateTimeOffset at);
}

/// <summary>Показания Windows. Диски — из сырых счётчиков WMI, остальное — без него: так дешевле.</summary>
public sealed partial class WindowsLoadSource : ILoadSource
{
    public LoadSnapshot Read(DateTimeOffset at)
    {
        if (!GetSystemTimes(out var idle, out var kernel, out var user)) throw new InvalidOperationException($"GetSystemTimes: ошибка {Marshal.GetLastPInvokeError()}");
        var memory = Memory();
        var (netIn, netOut) = Network();
        // Время ядра включает простой
        return new LoadSnapshot(at, idle, kernel + user, (int)((memory.TotalPhys - memory.AvailPhys) >> 20), W3wpMb(), netIn, netOut, Disks());
    }

    public static int RamMb() => (int)(Memory().TotalPhys >> 20);

    private static MemoryStatus Memory()
    {
        var status = new MemoryStatus { Length = (uint)Marshal.SizeOf<MemoryStatus>() };
        return GlobalMemoryStatusEx(ref status) ? status : throw new InvalidOperationException($"GlobalMemoryStatusEx: ошибка {Marshal.GetLastPInvokeError()}");
    }

    private static int W3wpMb()
    {
        long bytes = 0;
        foreach (var process in Process.GetProcessesByName("w3wp"))
            using (process)
                try
                {
                    bytes += process.WorkingSet64;
                }
                catch (InvalidOperationException)
                {
                    // процесс завершился между списком и чтением
                }

        return (int)(bytes >> 20);
    }

    private static (long In, long Out) Network()
    {
        long received = 0, sent = 0;
        foreach (var card in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (card.OperationalStatus != OperationalStatus.Up || card.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel) continue;
            // Драйверы-фильтры показывают ту же карту ещё несколько раз; адрес есть только у настоящей.
            if (card.GetIPProperties().UnicastAddresses.Count == 0) continue;
            var statistics = card.GetIPStatistics();
            received += statistics.BytesReceived;
            sent += statistics.BytesSent;
        }

        return (received, sent);
    }

    private static List<DiskCounters> Disks()
    {
        var sizes = DriveInfo.GetDrives().Where(d => d is { DriveType: DriveType.Fixed, IsReady: true })
            .ToDictionary(d => d.Name.TrimEnd('\\'), d => (d.TotalSize, d.TotalFreeSpace), StringComparer.OrdinalIgnoreCase);
        var disks = new List<DiskCounters>();
        using var searcher = new ManagementObjectSearcher(
            "SELECT Name, AvgDisksecPerTransfer, AvgDisksecPerTransfer_Base, Frequency_PerfTime, CurrentDiskQueueLength FROM Win32_PerfRawData_PerfDisk_LogicalDisk");
        using var rows = searcher.Get();
        foreach (var row in rows)
            using (row)
                if (row["Name"] is string name && sizes.TryGetValue(name, out var size))
                    disks.Add(new DiskCounters(name, Convert.ToUInt32(row["AvgDisksecPerTransfer"]), Convert.ToUInt32(row["AvgDisksecPerTransfer_Base"]),
                        Convert.ToUInt64(row["Frequency_PerfTime"]), Convert.ToInt32(row["CurrentDiskQueueLength"]), size.TotalSize, size.TotalFreeSpace));
        return disks;
    }

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GlobalMemoryStatusEx(ref MemoryStatus status);

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatus
    {
        public uint Length, Load;
        public ulong TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtendedVirtual;
    }
}
