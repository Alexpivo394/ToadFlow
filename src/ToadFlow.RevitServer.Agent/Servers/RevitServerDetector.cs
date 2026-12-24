using System.Text.RegularExpressions;

namespace ToadFlow.RevitServer.Agent.Servers;

/// <param name="Logs">Папка логов.</param>
/// <param name="Models">Папка моделей; null — в настройках сервера не нашлась.</param>
public sealed record RevitServerInstance(int Year, string Logs, string? Models);

/// <summary>Какие Revit Server стоят на машине: год — по папке данных, папка моделей — из настроек самого сервера.</summary>
public sealed partial class RevitServerDetector(string programData, string programFiles)
{
    /// <summary>По ним папка моделей отличается от любой другой с похожим именем.</summary>
    private static readonly string[] Marks = ["ModelLocationTable.db3", "super.lock"];

    private static readonly string[] Settings = ["*.config", "*.xml", "*.ini"];

    private static readonly EnumerationOptions Quiet = new() { RecurseSubdirectories = true, IgnoreInaccessible = true, MaxRecursionDepth = 6 };

    public static RevitServerDetector ForMachine() => new(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));

    public List<RevitServerInstance> Find()
    {
        var root = Path.Combine(programData, "Autodesk");
        if (!Directory.Exists(root)) return [];
        var found = new List<RevitServerInstance>();
        foreach (var folder in Directory.EnumerateDirectories(root, "Revit Server *"))
        {
            var logs = Path.Combine(folder, "Logs");
            if (!int.TryParse(Path.GetFileName(folder).AsSpan("Revit Server ".Length), out var year) || !Directory.Exists(logs)) continue;
            found.Add(new RevitServerInstance(year, logs, Models(year, folder)));
        }

        return found.OrderBy(s => s.Year).ToList();
    }

    private string? Models(int year, string data)
    {
        var folders = new[] { Path.Combine(programFiles, "Autodesk", $"Revit Server {year}"), Path.Combine(data, "Config") }.Where(Directory.Exists);
        var candidates = folders.SelectMany(f => Settings.SelectMany(mask => Directory.EnumerateFiles(f, mask, Quiet))).SelectMany(Paths).Append(Path.Combine(data, "Projects"))
            .Distinct(StringComparer.OrdinalIgnoreCase).Where(Directory.Exists).ToList();
        return candidates.Find(c => Marks.Any(m => File.Exists(Path.Combine(c, m))));
    }

    private static IEnumerable<string> Paths(string file)
    {
        try
        {
            return ProjectsPath().Matches(File.ReadAllText(file)).Select(m => m.Value).ToList();
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return [];
        }
    }

    [GeneratedRegex("""[A-Za-z]:\\[^"<>|\r\n;]*Projects""", RegexOptions.IgnoreCase)]
    private static partial Regex ProjectsPath();
}
