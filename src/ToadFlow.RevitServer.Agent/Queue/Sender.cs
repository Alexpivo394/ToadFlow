using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using ToadFlow.Agent.Config;

namespace ToadFlow.RevitServer.Agent.Queue;

/// <summary>Отдаёт очередь серверу ToadFlow, от старого к новому.</summary>
public sealed class Sender(DiskQueue queue, HttpClient http, AgentConfig config, string agentVersion, ILogger logger)
{
    private bool _single;
    private string? _problem;

    /// <summary>Отправить всё, что накопилось.</summary>
    /// <returns>Очередь опустела; false — сервер не принял, повторить позже.</returns>
    public async Task<bool> SendAsync(CancellationToken ct)
    {
        if (queue.Trim() is > 0 and var removed) logger.LogWarning("Очередь переполнена или старше недели: отброшено пачек {Count}", removed);
        while (queue.Peek(_single ? 1 : int.MaxValue) is { } batch)
        {
            if (batch.Items.Count > 0)
            {
                var status = await PostAsync(batch, ct);
                if (status is null) return false;
                if (IsRejected(status.Value))
                {
                    if (!_single)
                    {
                        _single = true; // найти, какой файл виноват: остальные сервер примет
                        continue;
                    }

                    logger.LogError("Сервер не принял пачку ({Status}), отброшена: {Items}", (int)status, Head(batch));
                }
                else if ((int)status >= 300)
                {
                    Problem(status.Value switch
                    {
                        HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => "сервер не узнаёт агента: ключ отозван или агент отключён в «Аналитике»",
                        HttpStatusCode.NotFound => "на сервере нет приёма данных Revit Server: он старше 3.9 или модуль «Аналитика» выключен",
                        _ => $"сервер ответил {(int)status}"
                    });
                    return false;
                }
                else Problem(null);
            }

            queue.Remove(batch);
        }

        _single = false;
        return true;
    }

    /// <summary>Пачка неверна сама по себе: повтор ничего не изменит, а держать её — остановить очередь навсегда.</summary>
    private static bool IsRejected(HttpStatusCode status) =>
        status is HttpStatusCode.BadRequest or HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.UnprocessableEntity;

    private async Task<HttpStatusCode?> PostAsync(QueueBatch batch, CancellationToken ct)
    {
        var body = new JsonObject { ["version"] = 1, ["agentVersion"] = agentVersion, ["items"] = new JsonArray(batch.Items.Select(i => i.DeepClone()).ToArray()) };
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{config.ServerUrl}/api/revit-server-agent/events");
        request.Headers.Add("X-Agent-Id", config.AgentId.ToString());
        request.Headers.Add("X-Agent-Key", config.Key);
        request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        try
        {
            using var response = await http.SendAsync(request, ct);
            return response.StatusCode;
        }
        catch (Exception exception) when (exception is HttpRequestException or IOException || exception is OperationCanceledException && !ct.IsCancellationRequested)
        {
            Problem($"нет связи с {config.ServerUrl}: {exception.Message}");
            return null;
        }
    }

    /// <summary>В журнал — только перемены: без связи строка раз в минуту забила бы его за ночь.</summary>
    private void Problem(string? text)
    {
        if (text == _problem) return;
        _problem = text;
        if (text is null) logger.LogInformation("Данные снова уходят на сервер");
        else logger.LogWarning("Данные копятся: {Problem}", text);
    }

    private static string Head(QueueBatch batch)
    {
        var text = batch.Items[0].ToJsonString();
        return text.Length > 300 ? text[..300] : text;
    }
}
