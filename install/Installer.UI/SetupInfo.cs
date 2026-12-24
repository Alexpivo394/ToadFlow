using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using WixToolset.Dtf.WindowsInstaller;

namespace Installer.UI;

/// <summary>Зачем запущен установщик.</summary>
public enum SetupMode
{
    Install,

    /// <summary>Стоит прежняя версия, эта её заменит.</summary>
    Upgrade,

    /// <summary>Эта же версия уже стоит: починить или удалить.</summary>
    Maintenance,

    /// <summary>Удаление из «Приложений» Windows или <c>msiexec /x</c>.</summary>
    Remove
}

/// <summary>Всё, что окну нужно от сессии MSI: читается один раз, пока сессия доступна.</summary>
public sealed class SetupInfo
{
    public Product Product { get; set; } = Product.Of(null);
    public string Version { get; set; } = "";
    public string PreviousVersion { get; set; } = "";
    public SetupMode Mode { get; set; }

    /// <summary>До трёх строк «Что нового».</summary>
    public IReadOnlyList<string> Highlights { get; set; } = Array.Empty<string>();

    /// <summary>Найденные Revit или Revit Server.</summary>
    public IReadOnlyList<int> Years { get; set; } = Array.Empty<int>();

    /// <summary>Агент уже подключён: страница подключения не нужна.</summary>
    public bool Connected { get; set; }

    /// <summary>Адрес и код из командной строки msiexec.</summary>
    public string Server { get; set; } = "";
    public string Code { get; set; } = "";

    /// <summary>Файл .msi — чтобы повторить после сбоя.</summary>
    public string Package { get; set; } = "";

    public string ReleaseUrl => "https://github.com/Alexpivo394/ToadFlow/releases/tag/" + Version;

    public static SetupInfo Read(Session session)
    {
        var product = Product.Of(session["TOAD_PRODUCT"]);
        var info = new SetupInfo
        {
            Product = product,
            Version = session["TOAD_VERSION"],
            Highlights = Decode(session["TOAD_HIGHLIGHTS"]).Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries).Take(3).ToArray(),
            Years = product.FindYears(),
            Connected = product.IsConnected(),
            Server = session["SERVER"],
            Code = session["CODE"],
            Package = session["OriginalDatabase"]
        };

        if (string.Equals(session["REMOVE"], "ALL", StringComparison.OrdinalIgnoreCase))
            info.Mode = SetupMode.Remove;
        else if (!string.IsNullOrEmpty(session["Installed"]))
            info.Mode = SetupMode.Maintenance;
        else if (Previous(session["UpgradeCode"], session["ProductCode"]) is { } previous)
        {
            info.Mode = SetupMode.Upgrade;
            info.PreviousVersion = previous.ToString(3);
        }

        return info;
    }

    /// <summary>Base64 от UTF-8: в кодовой странице пакета (1252) нет кириллицы.</summary>
    private static string Decode(string base64)
    {
        try
        {
            return Encoding.UTF8.GetString(Convert.FromBase64String(base64 ?? ""));
        }
        catch (FormatException)
        {
            return "";
        }
    }

    private static Version? Previous(string upgradeCode, string productCode) =>
        ProductInstallation.GetRelatedProducts(upgradeCode)
            .Where(p => p.ProductCode != productCode && p.IsInstalled)
            .Select(p => p.ProductVersion)
            .Where(v => v != null)
            .OrderByDescending(v => v)
            .FirstOrDefault();
}
