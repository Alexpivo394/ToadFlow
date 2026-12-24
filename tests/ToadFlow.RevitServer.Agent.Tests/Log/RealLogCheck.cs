using System.IO.Compression;
using ToadFlow.RevitServer.Agent.Log;

namespace ToadFlow.RevitServer.Agent.Tests.Log;

/// <summary>
///     Ручная сверка на настоящем логе (в git его нет): <c>RS_LOG=путь к .log или .zip</c>. Пишет рядом <c>.txt</c> с числами для сравнения с прежним разбором.
/// </summary>
[Explicit]
public class RealLogCheck
{
    [Test]
    public async Task Summary()
    {
        var path = Environment.GetEnvironmentVariable("RS_LOG") ?? throw new InvalidOperationException("Задайте RS_LOG");
        using var zip = path.EndsWith(".zip") ? ZipFile.OpenRead(path) : null;
        using var reader = new StreamReader(zip is null ? File.OpenRead(path) : zip.Entries.Single().Open());

        var tracker = new CallTracker();
        var aggregator = new LogAggregator(2024, "SRV", "ModelService", TimeZoneInfo.Local);
        var watch = System.Diagnostics.Stopwatch.StartNew();
        long lines = 0, foreign = 0;
        var items = new List<System.Text.Json.Nodes.JsonObject>();
        while (await reader.ReadLineAsync() is { } text)
        {
            if (!LogLine.TryParse(text, out var line))
            {
                foreign++;
                continue;
            }

            if (tracker.Add(new LogPosition(1, lines), line, out var error) is { } call) aggregator.Add(call);
            if (error is not null) aggregator.Add(error);
            if (++lines % 1000 != 0) continue;
            tracker.DropLost(line.At);
            aggregator.Advance(line.At, tracker.Open);
            items.AddRange(aggregator.TakeItems());
        }

        var output = new StringWriter();
        aggregator.Advance(DateTime.Now.AddYears(1), []);
        items.AddRange(aggregator.TakeItems());
        output.WriteLine($"строк {lines}, чужих {foreign}, {watch.Elapsed.TotalSeconds:0} с, записей {items.Count}, " +
                          $"минут {items.Count(i => i["type"]!.ToString() == "calls")}, ошибок {items.Count(i => i["type"]!.ToString() == "error")}");
        foreach (var group in items.Where(i => i["type"]!.ToString() == "operation").GroupBy(i => $"{i["kind"]} {i["outcome"]}").OrderBy(g => g.Key))
        {
            var seconds = group.Select(o => ((DateTimeOffset)o["endedAt"]! - (DateTimeOffset)o["startedAt"]!).TotalSeconds).Order().ToList();
            output.WriteLine($"{group.Key}: {seconds.Count}, медиана {seconds[seconds.Count / 2]:0.0}, p90 {seconds[seconds.Count * 9 / 10]:0.0}, макс {seconds[^1]:0}, " +
                              $"переделок {group.Count(o => (int)o["redos"]! > 0)}, доля сервера {group.Sum(o => (long)o["serverMs"]!) / 1000 / seconds.Sum():0.00}");
        }

        // Консоль теста перехвачена: итог — рядом с логом
        await File.WriteAllTextAsync(path + ".txt", output.ToString());
    }
}
