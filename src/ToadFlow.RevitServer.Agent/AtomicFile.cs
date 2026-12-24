namespace ToadFlow.RevitServer.Agent;

/// <summary>Запись файла целиком: после сбоя питания на диске либо старое содержимое, либо новое, но не половина.</summary>
internal static class AtomicFile
{
    public static void Write(string path, string text)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp";
        using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            using var writer = new StreamWriter(stream);
            writer.Write(text);
            writer.Flush();
            stream.Flush(true);
        }

        File.Move(temporary, path, true);
    }
}
