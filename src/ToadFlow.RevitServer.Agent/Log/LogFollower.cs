using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace ToadFlow.RevitServer.Agent.Log;

/// <summary>Место в логе между запусками службы: сам файл (не имя — оно меняется при ротации) и сколько байт прочитано.</summary>
public sealed record LogPlace(string FileId, long Offset);

/// <summary>Чем кончился шаг чтения.</summary>
/// <param name="Lines">Сколько строк отдано.</param>
/// <param name="AtEnd">Лог дочитан до конца.</param>
/// <param name="Gap">Часть лога пропущена, причина; null — чтение непрерывно.</param>
/// <param name="Missing">Файла лога нет.</param>
public sealed record LogStep(int Lines, bool AtEnd, string? Gap, bool Missing);

/// <summary>
///     Читает растущий лог через ротацию: <c>X.log</c> переименовывается в <c>X.log.N</c> (больше N — новее), новый начинается с нуля. Файл
///     узнаётся по идентификатору NTFS: имя, дата создания и размер в каталоге после переименования врут. Открывается так, чтобы
///     сервер мог его переименовать и удалить.
/// </summary>
/// <param name="maxLag">Отставание больше этого не догоняется: читать гигабайты рядом с работающим сервером дороже, чем потерять кусок.</param>
public sealed class LogFollower(string path, long maxLag = 1L << 30) : IDisposable
{
    private const int BlockSize = 256 * 1024;

    /// <summary>Строка длиннее — не лог: выбрасывается, а не копится в памяти.</summary>
    private const int MaxLine = 4 * 1024 * 1024;

    private readonly string _folder = Path.GetDirectoryName(path)!;
    private readonly string _name = Path.GetFileName(path);
    private byte[] _buffer = new byte[BlockSize];
    private char[] _chars = new char[BlockSize];

    /// <summary>В буфере — начало недописанной строки с места <see cref="_offset" />.</summary>
    private int _filled;

    private FileStream? _stream;
    private string _fileId = "";
    private int _file;
    private long _offset;
    private bool _started;

    public delegate void LineHandler(LogPosition position, ReadOnlySpan<char> line);

    /// <summary>Место после последней отданной строки.</summary>
    public LogPosition Position => new(_file, _offset);

    /// <summary>Файлы, открытые за этот запуск: место в прошлом файле ещё может понадобиться.</summary>
    private readonly Dictionary<int, string> _files = [];

    public LogPlace? PlaceOf(LogPosition position) => _files.TryGetValue(position.File, out var id) ? new LogPlace(id, position.Offset) : null;

    /// <summary>Прочитать не больше <paramref name="maxBytes" /> и отдать целые строки.</summary>
    /// <param name="saved">Место прошлого запуска; нужно только первому шагу. Нет его — чтение начинается с конца: прошлое не разбираем.</param>
    public LogStep Read(LogPlace? saved, LineHandler handler, int maxBytes = 32 * 1024 * 1024)
    {
        string? gap = null;
        if (!_started)
        {
            if (!Start(saved, ref gap)) return new LogStep(0, true, null, true);
            _started = true;
        }

        if (_stream is null && !OpenNext(ref gap)) return new LogStep(0, true, gap, true);

        var lines = 0;
        var left = maxBytes;
        while (left > 0)
        {
            var read = Fill();
            left -= read;
            lines += Split(handler);
            if (read > 0) continue;

            // Конец файла. Если под этим именем уже другой — этот дописан; но между чтением и проверкой могли успеть дописать ещё.
            var current = IdOf(path);
            if (current is null || current == _fileId)
            {
                if (_stream!.Length < _offset + _filled) Rewind(ref gap);
                return new LogStep(lines, true, gap, false);
            }

            if (Fill() > 0)
            {
                lines += Split(handler);
                continue;
            }

            if (!OpenNext(ref gap)) return new LogStep(lines, true, gap, true);
        }

        return new LogStep(lines, false, gap, false);
    }

    public void Dispose() => _stream?.Dispose();

    private bool Start(LogPlace? saved, ref string? gap)
    {
        if (saved is null)
        {
            if (!Open(path, 0)) return false;
            SkipToEnd();
            return true;
        }

        var files = Files();
        var index = files.FindIndex(f => f.Id == saved.FileId);
        if (index >= 0)
        {
            var lag = files.Skip(index).Sum(f => f.Length) - saved.Offset;
            if (lag <= maxLag && files[index].Length >= saved.Offset && Open(files[index].Path, saved.Offset)) return true;
            gap = $"служба отстала от лога на {lag / (1 << 20)} МБ";
        }
        else gap = "файл лога, на котором остановилась служба, уже удалён";

        if (!Open(path, 0))
        {
            gap = null;
            return false;
        }

        SkipToEnd();
        return true;
    }

    /// <summary>Следующий после нынешнего файл: за <c>X.log.N</c> — <c>X.log.N+1</c>, за последним — сам <c>X.log</c>.</summary>
    private bool OpenNext(ref string? gap)
    {
        var files = Files();
        var index = files.FindIndex(f => f.Id == _fileId);
        if (index >= 0 && index + 1 < files.Count) return Open(files[index + 1].Path, 0);
        if (index < 0 && _fileId.Length > 0) gap = "файл лога удалён раньше, чем дочитан следующий";
        return Open(path, 0);
    }

    /// <summary>Файлы лога от старого к новому; размер — по открытому файлу, в каталоге он отстаёт.</summary>
    private List<(string Path, string Id, long Length)> Files()
    {
        var files = new List<(long Order, string Path, string Id, long Length)>();
        string[] found;
        try
        {
            found = Directory.GetFiles(_folder, _name + "*");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return [];
        }

        foreach (var file in found)
        {
            var suffix = Path.GetFileName(file)[_name.Length..];
            long order;
            if (suffix.Length == 0) order = long.MaxValue;
            else if (suffix[0] != '.' || !long.TryParse(suffix.AsSpan(1), out order)) continue;
            using var stream = TryOpen(file);
            if (stream is not null) files.Add((order, file, Id(stream.SafeFileHandle), stream.Length));
        }

        return files.OrderBy(f => f.Order).Select(f => (f.Path, f.Id, f.Length)).ToList();
    }

    private bool Open(string file, long offset)
    {
        var stream = TryOpen(file);
        if (stream is null) return false;
        _stream?.Dispose();
        _stream = stream;
        _fileId = Id(stream.SafeFileHandle);
        _files[++_file] = _fileId;
        // Нужны только файлы, где ещё может быть незаконченная операция: двух прошлых хватает с запасом.
        _files.Remove(_file - 8);
        _offset = offset;
        _filled = 0;
        return true;
    }

    /// <summary>В конец, но на начало строки: недописанная строка дочитается целиком.</summary>
    private void SkipToEnd()
    {
        var length = _stream!.Length;
        _offset = Math.Max(0, length - BlockSize);
        var read = RandomAccess.Read(_stream.SafeFileHandle, _buffer, _offset);
        var last = _buffer.AsSpan(0, read).LastIndexOf((byte)'\n');
        _offset = last >= 0 ? _offset + last + 1 : length;
    }

    /// <summary>Файл стал короче прочитанного: его очистили на месте.</summary>
    private void Rewind(ref string? gap)
    {
        gap = "файл лога очищен";
        _files[++_file] = _fileId;
        _offset = 0;
        _filled = 0;
    }

    private int Fill()
    {
        if (_filled == _buffer.Length)
        {
            if (_buffer.Length >= MaxLine)
            {
                _offset += _filled;
                _filled = 0;
            }
            else Array.Resize(ref _buffer, _buffer.Length * 2);
        }

        var read = RandomAccess.Read(_stream!.SafeFileHandle, _buffer.AsSpan(_filled), _offset + _filled);
        _filled += read;
        return read;
    }

    private int Split(LineHandler handler)
    {
        var lines = 0;
        var start = 0;
        while (_buffer.AsSpan(start, _filled - start).IndexOf((byte)'\n') is >= 0 and var length)
        {
            var bytes = _buffer.AsSpan(start, length).TrimEnd((byte)'\r');
            if (bytes.StartsWith(Encoding.UTF8.Preamble)) bytes = bytes[Encoding.UTF8.Preamble.Length..];
            if (_chars.Length < bytes.Length) _chars = new char[bytes.Length];
            var position = new LogPosition(_file, _offset);
            start += length + 1;
            _offset += length + 1;
            if (bytes.IsEmpty) continue;
            handler(position, _chars.AsSpan(0, Encoding.UTF8.GetChars(bytes, _chars)));
            lines++;
        }

        _buffer.AsSpan(start, _filled - start).CopyTo(_buffer);
        _filled -= start;
        return lines;
    }

    private static FileStream? TryOpen(string file)
    {
        try
        {
            return new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string? IdOf(string file)
    {
        using var stream = TryOpen(file);
        return stream is null ? null : Id(stream.SafeFileHandle);
    }

    private static string Id(SafeFileHandle handle)
    {
        if (!GetFileInformationByHandle(handle, out var info)) throw new IOException($"Не удалось узнать файл лога: ошибка {Marshal.GetLastPInvokeError()}");
        return $"{info.Volume:x8}-{info.IndexHigh:x8}{info.IndexLow:x8}";
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct FileInformation
    {
        public uint Attributes;
        public long CreationTime, AccessTime, WriteTime;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
}
