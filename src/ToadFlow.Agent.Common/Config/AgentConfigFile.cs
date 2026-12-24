using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ToadFlow.Agent.Config;

/// <param name="ServerUrl">Адрес сервера ToadFlow, например http://toadflow:8080.</param>
/// <param name="Key">Ключ агента, выданный при регистрации.</param>
public sealed record AgentConfig(string ServerUrl, Guid AgentId, string Key);

/// <summary>Файл agent.json в папке агента. Ключ шифруется DPAPI на уровне машины: файл бесполезен на другом компьютере.</summary>
/// <param name="entropy">Своя у каждого вида агента: ключ одного не прочитает другой.</param>
public sealed class AgentConfigFile(string folder, byte[] entropy)
{
    private readonly string _path = Path.Combine(folder, "agent.json");

    public AgentConfig? Load()
    {
        if (!File.Exists(_path)) return null;

        try
        {
            var stored = JsonSerializer.Deserialize<Stored>(File.ReadAllText(_path, Encoding.UTF8), JsonSerializerOptions.Web);
            if (stored is null || string.IsNullOrEmpty(stored.ServerUrl) || string.IsNullOrEmpty(stored.ProtectedKey)) return null;

            var key = Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(stored.ProtectedKey), entropy, DataProtectionScope.LocalMachine));
            return new AgentConfig(stored.ServerUrl, stored.AgentId, key);
        }
        catch (Exception exception) when (exception is JsonException or FormatException or CryptographicException)
        {
            return null; // файл испорчен или с другой машины — агент попросит зарегистрироваться заново
        }
    }

    public void Save(AgentConfig config)
    {
        Directory.CreateDirectory(folder);
        var protectedKey = ProtectedData.Protect(Encoding.UTF8.GetBytes(config.Key), entropy, DataProtectionScope.LocalMachine);
        var stored = new Stored(config.ServerUrl, config.AgentId, Convert.ToBase64String(protectedKey));
        File.WriteAllText(_path, JsonSerializer.Serialize(stored, JsonSerializerOptions.Web), Encoding.UTF8);
    }

    private sealed record Stored(string ServerUrl, Guid AgentId, string ProtectedKey);
}
