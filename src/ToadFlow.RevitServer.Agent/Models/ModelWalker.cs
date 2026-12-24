namespace ToadFlow.RevitServer.Agent.Models;

/// <param name="Path">Путь от папки моделей через <c>/</c> — такой же, как в <c>RSN://сервер/…</c>.</param>
/// <param name="ChangedAt">Когда менялась папка данных модели: новая версия добавляет в неё файлы.</param>
public sealed record ModelFolder(string Path, DateTime ChangedAt);

/// <param name="Complete">Обошли всё: только тогда отсутствие модели значит, что её удалили.</param>
public sealed record ModelTree(IReadOnlyList<ModelFolder> Models, bool Complete);

/// <summary>Модели на диске: папка <c>*.rvt</c> — модель. Файлы внутри моделей не открываются, папки только перечисляются.</summary>
public static class ModelWalker
{
    public static ModelTree Walk(string root)
    {
        var models = new List<ModelFolder>();
        var complete = Directory.Exists(root);
        var queue = new Stack<string>();
        if (complete) queue.Push(root);
        while (queue.TryPop(out var folder))
        {
            try
            {
                foreach (var child in Directory.EnumerateDirectories(folder))
                {
                    if (!child.EndsWith(".rvt", StringComparison.OrdinalIgnoreCase))
                    {
                        queue.Push(child);
                        continue;
                    }

                    var data = Path.Combine(child, "Data");
                    models.Add(new ModelFolder(Path.GetRelativePath(root, child).Replace('\\', '/'),
                        Directory.GetLastWriteTimeUtc(Directory.Exists(data) ? data : child)));
                }
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                complete = false; // папку удалили или закрыли, пока шёл обход
            }
        }

        return new ModelTree(models, complete);
    }
}
