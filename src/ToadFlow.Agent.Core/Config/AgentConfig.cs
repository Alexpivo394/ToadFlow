namespace ToadFlow.Agent.Config;

/// <summary>Конфигурация агента фермы в %ProgramData%\ToadFlow\Agent\agent.json.</summary>
public static class AgentConfigStore
{
    private static readonly byte[] Entropy = "ToadFlow.Agent.Key"u8.ToArray();

    /// <summary>Папка читается при каждом вызове: тесты подменяют её.</summary>
    private static AgentConfigFile File => new(AgentPaths.Root, Entropy);

    public static AgentConfig? Load() => File.Load();

    public static void Save(AgentConfig config) => File.Save(config);
}
