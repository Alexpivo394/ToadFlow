using System.Text.Json;
using System.Text.Json.Nodes;

namespace ToadFlow.RevitServer.Agent.Queue;

/// <param name="Files">Из каких файлов собрана пачка: удаляются после ответа сервера.</param>
public sealed record QueueBatch(IReadOnlyList<string> Files, IReadOnlyList<JsonNode> Items);

/// <summary>
///     Очередь на диске: записи переживают обрыв связи и перезапуск. Файл — до 500 записей, имя растёт со временем. Держит неделю и
///     200 МБ, дальше отбрасывает самое старое: на сервере Revit место важнее старых графиков.
/// </summary>
public sealed class DiskQueue(string folder, TimeProvider time, long maxBytes = 200L << 20)
{
    /// <summary>Больше сервер в одном запросе не принимает.</summary>
    public const int MaxItems = 500;

    private static readonly TimeSpan Keep = TimeSpan.FromDays(7);

    private readonly Lock _sync = new();
    private long _last;

    /// <summary>Записать на диск; вернулся — записи не потеряются.</summary>
    public void Add(IReadOnlyList<JsonObject> items)
    {
        foreach (var part in items.Chunk(MaxItems))
            lock (_sync)
            {
                // Имя — время постановки, но всегда больше прошлого: часы могли перевести назад.
                _last = Math.Max(_last + 1, time.GetUtcNow().UtcTicks);
                AtomicFile.Write(Path.Combine(folder, $"{_last:D20}.json"), new JsonArray(part.Select(i => (JsonNode)i).ToArray()).ToJsonString());
            }
    }

    /// <summary>Самые старые записи; null — очередь пуста.</summary>
    /// <param name="maxFiles">1 — разобрать пачку, которую сервер не принял, по одному файлу.</param>
    public QueueBatch? Peek(int maxFiles = int.MaxValue)
    {
        var files = new List<string>();
        var items = new List<JsonNode>();
        foreach (var file in Files())
        {
            if (files.Count >= maxFiles) break;
            JsonArray? read;
            try
            {
                read = JsonNode.Parse(File.ReadAllText(file))?.AsArray();
            }
            catch (Exception exception) when (exception is JsonException or InvalidOperationException)
            {
                read = null; // испорчен диском: пустой файл удалится вместе с пачкой
            }

            if (items.Count + (read?.Count ?? 0) > MaxItems) break;
            files.Add(file);
            foreach (var item in read?.ToList() ?? [])
            {
                read!.Remove(item);
                if (item is not null) items.Add(item);
            }
        }

        return files.Count == 0 ? null : new QueueBatch(files, items);
    }

    public void Remove(QueueBatch batch)
    {
        foreach (var file in batch.Files) File.Delete(file);
    }

    /// <summary>Отбросить лишнее.</summary>
    /// <returns>Сколько файлов удалено.</returns>
    public int Trim()
    {
        var files = Files().Select(f => new FileInfo(f)).ToList();
        var total = files.Sum(f => f.Length);
        var old = time.GetUtcNow().Subtract(Keep).UtcTicks;
        var removed = 0;
        foreach (var file in files)
        {
            if (total <= maxBytes && long.Parse(Path.GetFileNameWithoutExtension(file.Name)) >= old) break;
            total -= file.Length;
            file.Delete();
            removed++;
        }

        return removed;
    }

    private List<string> Files() => Directory.Exists(folder)
        ? Directory.GetFiles(folder, "*.json").Where(f => long.TryParse(Path.GetFileNameWithoutExtension(f), out _)).Order(StringComparer.Ordinal).ToList()
        : [];
}
