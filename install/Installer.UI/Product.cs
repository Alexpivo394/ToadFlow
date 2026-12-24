using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Win32;

namespace Installer.UI;

/// <summary>Чем два установщика отличаются друг от друга: имя, что искать на машине, где подключаться и что сказать.</summary>
public abstract class Product
{
    public static Product Of(string? id) => id == "RevitServer" ? new RevitServerProduct() : new FarmProduct();

    public abstract string Name { get; }

    /// <summary>Одна-две фразы на первой странице.</summary>
    public abstract string About { get; }

    /// <summary>Адрес проверки кода на сервере ToadFlow.</summary>
    public abstract string CheckPath { get; }

    /// <summary>Где в вебе взять код.</summary>
    public abstract string CodeHint { get; }
    public abstract string CodePlaceholder { get; }

    /// <summary>Что будет, если подключение пропустить.</summary>
    public abstract string SkipHint { get; }

    public abstract string HelpUrl { get; }

    /// <summary>Годы того, ради чего ставится агент, на этой машине.</summary>
    public abstract IReadOnlyList<int> FindYears();
    public abstract string FoundTitle(IReadOnlyList<int> years);
    public abstract string FoundHint(IReadOnlyList<int> years);

    /// <summary>Без найденного ставить почти наверняка незачем — предупредить.</summary>
    public abstract bool WarnWhenNothingFound { get; }

    /// <summary>Агент на этой машине уже подключён к ToadFlow.</summary>
    public abstract bool IsConnected();

    /// <summary>О чём сказать перед обновлением и удалением; пусто — не о чем.</summary>
    public abstract string StopWarning { get; }

    public abstract string DoneText(bool connected);
    public abstract string RemovedText { get; }

    /// <summary>«2022 и 2024», «2022, 2024 и 2025».</summary>
    public static string Years(IReadOnlyList<int> years) =>
        years.Count <= 1 ? string.Concat(years) : string.Join(", ", years.Take(years.Count - 1)) + " и " + years[years.Count - 1];

    protected static bool HasKey(string path)
    {
        try
        {
            using var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = root.OpenSubKey(path);
            return key != null;
        }
        catch (Exception exception) when (exception is UnauthorizedAccessException or System.Security.SecurityException or IOException)
        {
            return false;
        }
    }

    protected static string ProgramData => Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
}

public sealed class FarmProduct : Product
{
    public override string Name => "ToadFlow Agent";
    public override string About => "Машина становится частью фермы: агент держит Revit и выполняет задания ToadFlow. Вместе с ним ставится аддин для Revit.";
    public override string CheckPath => "/api/agents/check-code";
    public override string CodeHint => "Код выдаёт администратор: «Ферма → Агенты → Подключить агента».";
    public override string CodePlaceholder => "TF-XXXX-XXXX";
    public override string SkipHint => "Можно и позже: агент спросит адрес и код при запуске.";
    public override string HelpUrl => "https://github.com/Alexpivo394/ToadFlow/wiki/Agent";
    public override IReadOnlyList<int> FindYears() => Enumerable.Range(2020, 11).Where(year => HasKey($@"SOFTWARE\Autodesk\Revit\Autodesk Revit {year}")).ToArray();
    public override string FoundTitle(IReadOnlyList<int> years) => years.Count == 0 ? "Revit не найден" : "Revit " + Years(years);

    public override string FoundHint(IReadOnlyList<int> years) =>
        years.Count == 0 ? "агент поставится, но задания пойдут, когда на машине появится Revit" : "сколько экземпляров держать, задаётся в вебе";

    public override bool WarnWhenNothingFound => false;
    public override bool IsConnected() => File.Exists(Path.Combine(ProgramData, "ToadFlow", "Agent", "agent.json"));

    public override string StopWarning => System.Diagnostics.Process.GetProcessesByName("ToadFlow.Agent").Length > 0
        ? "Агент закроется вместе со своими Revit. Задания, которые сейчас выполняются, сервер повторит."
        : "";

    public override string DoneText(bool connected) => connected
        ? "Агент запущен, его значок — в трее. Машина видна в вебе: «Ферма → Агенты»."
        : "Агент запущен и ждёт подключения: укажите адрес ToadFlow и код в его окне.";

    public override string RemovedText => "Агент и аддин удалены. Адрес сервера и ключ остались на машине — пригодятся, если поставите агента снова.";
}

public sealed class RevitServerProduct : Product
{
    public override string Name => "ToadFlow Revit Server Agent";
    public override string About => "Служба на машине с Revit Server: нагрузка, работа сервера, модели и блокировки уходят в «Аналитику» ToadFlow. Сам Revit Server она не меняет.";
    public override string CheckPath => "/api/revit-server-agent/check-code";
    public override string CodeHint => "Код выдаёт администратор: «Аналитика → Серверы → Подключить сервер».";
    public override string CodePlaceholder => "RS-XXXX-XXXX";
    public override string SkipHint => "Можно и позже: запустите этот установщик ещё раз.";
    public override string HelpUrl => "https://github.com/Alexpivo394/ToadFlow/wiki/Revit-Server-Agent";

    public override IReadOnlyList<int> FindYears() =>
        Enumerable.Range(2016, 20).Where(year => Directory.Exists(Path.Combine(ProgramData, "Autodesk", "Revit Server " + year, "Logs"))).ToArray();

    public override string FoundTitle(IReadOnlyList<int> years) => years.Count == 0 ? "Revit Server не найден" : "Revit Server " + Years(years);
    public override string FoundHint(IReadOnlyList<int> years) =>
        years.Count == 0 ? "на этой машине нет его папки логов" : "данные пойдут по каждому из них";

    public override bool WarnWhenNothingFound => true;

    /// <summary>Папку службы обычный пользователь прочитать не может, поэтому подключение служба отмечает в реестре.</summary>
    public override bool IsConnected() => HasKey(@"SOFTWARE\ToadFlow\RevitServerAgent");

    public override string StopWarning => "";

    public override string DoneText(bool connected) => connected
        ? "Служба работает, первые данные появятся в течение минуты: «Аналитика → Серверы»."
        : "Служба работает, но ещё не подключена к ToadFlow. Чтобы подключить, запустите установщик ещё раз.";

    public override string RemovedText => "Служба и её данные удалены. В вебе сервер останется с прежней историей и отметкой «нет связи».";
}
