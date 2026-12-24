using System.Security.Cryptography;

namespace ToadFlow.Server.Agents;

public sealed record CheckCodeRequest(string? Code);

/// <summary>Одноразовые коды подключения и ключи агентов — общие правила для агентов фермы (<c>TF-</c>) и Revit Server (<c>RS-</c>).</summary>
public static class AgentCodes
{
    public const string FarmPrefix = "TF";
    public const string RevitServerPrefix = "RS";

    /// <summary>Текст отказа: неверный, использованный и истёкший код не различаются, чтобы коды нельзя было перебирать.</summary>
    public const string Invalid = "Код недействителен: он неверный, уже использован или истёк";

    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    private const string Alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

    public static string New(string prefix) => $"{prefix}-{RandomNumberGenerator.GetString(Alphabet, 4)}-{RandomNumberGenerator.GetString(Alphabet, 4)}";

    public static string NewKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static string Normalize(string? code) => (code ?? "").Trim().ToUpperInvariant();

    /// <summary>Код другого вида агента: текст, где его взять и куда вводить; null — вид тот.</summary>
    public static string? WrongKind(string code, string expected) => (code.Split('-')[0], expected) switch
    {
        (FarmPrefix, RevitServerPrefix) => "Это код агента фермы. Код для Revit Server — в «Аналитика → Серверы → Подключить сервер»",
        (RevitServerPrefix, FarmPrefix) => "Это код агента Revit Server. Код для агента фермы — в «Ферма → Агенты → Подключить агента»",
        _ => null
    };
}
