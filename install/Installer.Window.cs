using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using WixSharp;

namespace Installer;

/// <summary>
///     Окно установщика (install/Installer.UI) в пакете: WixSharp не умеет упаковать сборку .NET Framework, поэтому окно пакует себя само,
///     а сюда приходит готовый файл — в таблицу MsiEmbeddedUI. Тихой установке (<c>/qn</c>) окно не мешает.
/// </summary>
public static partial class Window
{
    /// <summary>Те же имена — в SetupViewModel окна: по ним оно узнаёт шаг.</summary>
    public const string StopAction = "ToadStopAgent", RegisterAction = "ToadRegister", CleanupAction = "ToadCleanup";

    private const string Package = @"install\Installer.UI\bin\Release\ToadFlow.Installer.UI.CA.dll";

    /// <param name="product">Farm или RevitServer: тексты окна.</param>
    public static void Attach(Project project, string product, string version)
    {
        if (!System.IO.File.Exists(Package)) throw new FileNotFoundException($"Окно установщика не собрано: {Package}");
        var package = Path.GetFullPath(Package);
        project.WixSourceGenerated += document =>
        {
            var ns = document.Root!.Name.Namespace;
            var root = document.Root.Element(ns + "Package")!;
            // По умолчанию 1252: описание службы и отказ ставить старую версию поверх новой превратились бы в «???».
            root.SetAttributeValue("Codepage", "1251");
            root.Add(new XElement(ns + "UI",
                new XElement(ns + "EmbeddedUI", new XAttribute("Id", "ToadFlowWindow"), new XAttribute("SourceFile", package))));
        };

        var properties = new List<Property>
        {
            // Окно открывается до запроса прав администратора: без Secure адрес и код не дошли бы до самой установки.
            new("SERVER", "") { Secure = true },
            // Hidden: код не попадает в журнал.
            new("CODE", "") { Secure = true, Hidden = true },
            new("TOAD_PRODUCT", product),
            new("TOAD_VERSION", version),
            // Журнал в %TEMP%\MSI*.LOG: его открывает страница ошибки.
            new("MsiLogging", "voicewarmup")
        };
        // Пустых свойств в MSI не бывает: нет раздела в Changelog — нет и «Что нового». Base64: в кодовой странице пакета нет кириллицы.
        if (Highlights(version) is { Length: > 0 } highlights) properties.Add(new Property("TOAD_HIGHLIGHTS", Convert.ToBase64String(Encoding.UTF8.GetBytes(highlights))));
        project.Properties = [.. project.Properties, .. properties];
    }

    /// <summary>До трёх первых пунктов раздела версии в Changelog.md: первое предложение каждого, без разметки, через «|».</summary>
    public static string Highlights(string version)
    {
        if (!System.IO.File.Exists("Changelog.md")) return "";
        return string.Join("|", System.IO.File.ReadAllLines("Changelog.md")
            .SkipWhile(line => !Regex.IsMatch(line, $@"^# {Regex.Escape(version)}(\s|$)")).Skip(1)
            .TakeWhile(line => !line.StartsWith("# "))
            .Where(line => line.StartsWith("- "))
            .Select(line => Sentence().Split(Link().Replace(line[2..], "$1").Replace("`", "").Replace("**", "").Replace("|", "/"))[0].Trim().TrimEnd('.'))
            .Take(3));
    }

    [GeneratedRegex(@"\[([^\]]+)\]\([^)]+\)")]
    private static partial Regex Link();

    [GeneratedRegex(@"(?<=\.)\s+(?=[А-ЯA-Z«])")]
    private static partial Regex Sentence();
}
