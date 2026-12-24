using System.Net;
using System.Text;
using Installer.UI;
using Shouldly;

namespace ToadFlow.RevitServer.Agent.Tests.Installer;

/// <summary>Проверка адреса и кода в окне установщика (install/Installer.UI/ConnectCheck.cs подключён сюда файлом).</summary>
public sealed class ConnectCheckTests
{
    [Test]
    [Arguments("toadflow:8080", "http://toadflow:8080")]
    [Arguments(" http://toadflow:8080/ ", "http://toadflow:8080")]
    [Arguments("https://flow.example.ru/", "https://flow.example.ru")]
    [Arguments("", null)]
    [Arguments("ftp://toadflow", null)]
    [Arguments("http://toad\" --x", null)]
    [Arguments("http://[CODE]", null)]
    public void Server_Normalized(string text, string? expected) => ConnectCheck.Server(text).ShouldBe(expected);

    [Test]
    [Arguments(" rs-abcd-2345 ", "RS-ABCD-2345")]
    [Arguments("RS-AB\"CD", null)]
    [Arguments("", null)]
    public void Code_Normalized(string text, string? expected) => ConnectCheck.NormalizeCode(text).ShouldBe(expected);

    [Test]
    [Arguments(HttpStatusCode.NoContent, "", null)]
    [Arguments(HttpStatusCode.NotFound, "<html>", null)] // сервер старше 3.9: проверки кода ещё нет
    [Arguments(HttpStatusCode.BadRequest, "{\"error\":\"\\u041a\\u043e\\u0434 \\u0438\\u0441\\u0442\\u0451\\u043a\"}", "Код истёк")]
    [Arguments(HttpStatusCode.BadRequest, "не json", "Сервер не принял код.")]
    [Arguments(HttpStatusCode.TooManyRequests, "", "Слишком много попыток. Подождите минуту.")]
    [Arguments(HttpStatusCode.BadGateway, "", "Сервер ответил ошибкой 502. Это точно адрес ToadFlow?")]
    public async Task Answer_Explained(HttpStatusCode status, string body, string? expected)
    {
        using var client = new HttpClient(new Answer(status, body));
        (await ConnectCheck.AskAsync(client, "http://toadflow", "/api/revit-server-agent/check-code", "RS-ABCD-2345")).ShouldBe(expected);
    }

    [Test]
    public async Task NoServer_Explained()
    {
        using var client = new HttpClient(new Answer(null, ""));
        (await ConnectCheck.AskAsync(client, "http://toadflow", "/x", "RS-1")).ShouldBe("Сервер http://toadflow не отвечает. Проверьте адрес и сеть.");
    }

    private sealed class Answer(HttpStatusCode? status, string body) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) => status is { } code
            ? Task.FromResult(new HttpResponseMessage(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") })
            : throw new HttpRequestException("нет сервера");
    }
}
