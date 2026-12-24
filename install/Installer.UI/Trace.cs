using System;
using System.IO;

namespace Installer.UI;

/// <summary>Журнал окна в %TEMP%\ToadFlow.Installer.log: запуск, выбор, сбои. Кода подключения в нём нет.</summary>
public static class Trace
{
    private static readonly string Path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "ToadFlow.Installer.log");
    private static readonly object Gate = new();

    public static void Write(string text)
    {
        try
        {
            lock (Gate) File.AppendAllText(Path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff ") + text + Environment.NewLine);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // Лучше без журнала, чем без установки.
        }
    }
}
