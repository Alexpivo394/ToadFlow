using System.Text.Json;

namespace ToadFlow.Server.Usage.Ingest;

/// <summary>Запись пачки неверна: она пропускается, остальные сохраняются.</summary>
internal sealed class InvalidItemException : Exception;

/// <summary>Чтение полей записи: обязательное поле, которого нет или оно неверное, бросает <see cref="InvalidItemException" />.</summary>
internal readonly struct ItemReader(JsonElement item, DateTimeOffset now)
{
    private JsonElement? Get(string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined) ? value : null;

    /// <summary>Поле прислано; <c>null</c> — всё равно что нет.</summary>
    public bool Has(string name) => Get(name) is not null;

    public string? String(string name) => Get(name) is { ValueKind: JsonValueKind.String } value ? value.GetString() : null;

    public string? Text(string name, int max) =>
        String(name)?.Replace("\0", "").Trim() is { Length: > 0 } text ? text.Length > max ? text[..max] : text : null;

    public string Required(string name, int max) => Text(name, max) ?? throw new InvalidItemException();

    public string? OneOf(string name, string[] allowed) => String(name) is { } value
        ? allowed.FirstOrDefault(a => a.Equals(value, StringComparison.OrdinalIgnoreCase)) ?? throw new InvalidItemException()
        : null;

    public int? Int(string name) => Get(name) switch
    {
        null => null,
        { ValueKind: JsonValueKind.Number } value when value.TryGetInt64(out var number) => number is >= int.MinValue and <= int.MaxValue
            ? (int)number
            : throw new InvalidItemException(),
        _ => throw new InvalidItemException()
    };

    public long? Long(string name) => Get(name) switch
    {
        null => null,
        { ValueKind: JsonValueKind.Number } value when value.TryGetInt64(out var number) => number,
        _ => throw new InvalidItemException()
    };

    public Guid Guid(string name) =>
        Get(name) is { ValueKind: JsonValueKind.String } value && value.TryGetGuid(out var id) && id != System.Guid.Empty
            ? id
            : throw new InvalidItemException();

    /// <summary>Время UTC; из будущего дальше допуска — запись неверна.</summary>
    public DateTimeOffset Time(string name)
    {
        if (Get(name) is not { ValueKind: JsonValueKind.String } value || !value.TryGetDateTimeOffset(out var at)) throw new InvalidItemException();
        at = at.ToUniversalTime();
        return at > now + UsageIngest.FutureTolerance ? throw new InvalidItemException() : at;
    }

    /// <summary>Местный день машины; дальше завтрашнего по UTC быть не может.</summary>
    public DateOnly Day(string name)
    {
        if (String(name) is not { } text || !DateOnly.TryParseExact(text, "yyyy-MM-dd", out var day)) throw new InvalidItemException();
        return day > DateOnly.FromDateTime(now.UtcDateTime).AddDays(1) ? throw new InvalidItemException() : day;
    }

    public int[] Years(string name) => Get(name) is { ValueKind: JsonValueKind.Array } value
        ? value.EnumerateArray().Where(y => y.ValueKind == JsonValueKind.Number && y.TryGetInt32(out _)).Select(y => y.GetInt32())
            .Where(y => y is >= 2000 and < 2100).Distinct().Order().ToArray()
        : [];

    /// <summary>Дробное число; у отрицательного значения запись неверна: таких показателей нет.</summary>
    public double? Double(string name) => Get(name) switch
    {
        null => null,
        { ValueKind: JsonValueKind.Number } value when value.TryGetDouble(out var number) && double.IsFinite(number) && number >= 0 => number,
        _ => throw new InvalidItemException()
    };

    /// <summary>Неотрицательное целое.</summary>
    public int? Count(string name) => Int(name) is { } value ? value >= 0 ? value : throw new InvalidItemException() : null;

    /// <summary>Неотрицательное длинное целое.</summary>
    public long? Amount(string name) => Long(name) is { } value ? value >= 0 ? value : throw new InvalidItemException() : null;

    public bool Flag(string name) => Get(name) is { ValueKind: JsonValueKind.True };

    public DateTimeOffset? OptionalTime(string name) => Get(name) is null ? null : Time(name);

    public Guid? OptionalGuid(string name) => Get(name) is null ? null : Guid(name);

    public string[] Strings(string name, int max) => Get(name) is { ValueKind: JsonValueKind.Array } value
        ? value.EnumerateArray().Where(v => v.ValueKind == JsonValueKind.String).Select(v => v.GetString()!.Replace("\0", "").Trim())
            .Where(v => v.Length > 0).Select(v => v.Length > max ? v[..max] : v).Distinct().ToArray()
        : [];

    /// <summary>Вложенные записи списка; нет списка — пусто.</summary>
    public List<ItemReader> List(string name)
    {
        var at = now;
        return Get(name) is { ValueKind: JsonValueKind.Array } value
            ? value.EnumerateArray().Where(v => v.ValueKind == JsonValueKind.Object).Select(v => new ItemReader(v, at)).ToList()
            : [];
    }

    /// <summary>Вложенный объект «имя → запись»; нет объекта — пусто.</summary>
    public List<(string Name, ItemReader Value)> Map(string name)
    {
        var at = now;
        return Get(name) is { ValueKind: JsonValueKind.Object } value
            ? value.EnumerateObject().Where(p => p.Value.ValueKind == JsonValueKind.Object).Select(p => (p.Name, new ItemReader(p.Value, at))).ToList()
            : [];
    }
}
