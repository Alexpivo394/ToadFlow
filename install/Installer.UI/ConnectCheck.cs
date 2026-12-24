using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace Installer.UI;

/// <summary>Адрес ToadFlow и код подключения: разбор введённого и проверка кода до установки. Код при проверке не тратится.</summary>
/// <remarks>internal: упаковщик WiX перебирает открытые методы и спотыкается о HttpClient в их параметрах.</remarks>
internal static class ConnectCheck
{
    private static readonly Regex Code = new(@"^[A-Z0-9]+(-[A-Z0-9]+)*$");

    /// <summary>Адрес в том виде, в котором он уйдёт агенту; null — это не адрес. Без «http://» — дописывается.</summary>
    public static string? Server(string? text)
    {
        var value = (text ?? "").Trim().TrimEnd('/');
        if (value.Length == 0) return null;
        if (value.IndexOf("://", StringComparison.Ordinal) < 0) value = "http://" + value;
        // Адрес попадает в командную строку агента: кавычек и пробелов в нём быть не может.
        if (value.IndexOfAny(new[] { '"', ' ', '[', ']' }) >= 0) return null;
        return Uri.TryCreate(value, UriKind.Absolute, out var uri) && (uri.Scheme == "http" || uri.Scheme == "https") && uri.Host.Length > 0 ? value : null;
    }

    /// <summary>Код без пробелов и большими буквами; null — на код не похоже.</summary>
    public static string? NormalizeCode(string? text)
    {
        var value = (text ?? "").Trim().ToUpperInvariant();
        return Code.IsMatch(value) ? value : null;
    }

    /// <summary>Спросить сервер, годится ли код. null — годится или сервер такой проверки ещё не умеет; иначе — что не так.</summary>
    public static async Task<string?> AskAsync(HttpClient client, string server, string path, string code)
    {
        HttpResponseMessage response;
        try
        {
            using var body = new StringContent("{\"code\":\"" + code + "\"}", Encoding.UTF8, "application/json");
            response = await client.PostAsync(server + path, body).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException or InvalidOperationException)
        {
            return "Сервер " + server + " не отвечает. Проверьте адрес и сеть.";
        }

        using (response)
        {
            if (response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.NotFound) return null;
            if ((int)response.StatusCode == 429) return "Слишком много попыток. Подождите минуту.";
            if (response.StatusCode != HttpStatusCode.BadRequest) return "Сервер ответил ошибкой " + (int)response.StatusCode + ". Это точно адрес ToadFlow?";
            return Message(await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false)) ?? "Сервер не принял код.";
        }
    }

    private static string? Message(byte[] json)
    {
        try
        {
            using var stream = new MemoryStream(json);
            var error = (ErrorBody?)new DataContractJsonSerializer(typeof(ErrorBody)).ReadObject(stream);
            return string.IsNullOrWhiteSpace(error?.Error) ? null : error!.Error;
        }
        catch (Exception exception) when (exception is SerializationException or FormatException)
        {
            return null;
        }
    }

    [DataContract]
    private sealed class ErrorBody
    {
        [DataMember(Name = "error")]
        public string? Error { get; set; }
    }
}
