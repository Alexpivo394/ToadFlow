using System.Net;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Shouldly;
using ToadFlow.Agent.Config;
using ToadFlow.RevitServer.Agent.Queue;

namespace ToadFlow.RevitServer.Agent.Tests.Queue;

public class QueueTests : IDisposable
{
    private readonly TempFolder _temp = new();
    private readonly FakeTimeProvider _time = new(new DateTimeOffset(2026, 12, 24, 12, 0, 0, TimeSpan.Zero));

    public void Dispose() => _temp.Dispose();

    private DiskQueue Queue(long maxBytes = 200L << 20) => new(_temp.Path, _time, maxBytes);

    private static JsonObject Item(int n) => new() { ["type"] = "load", ["n"] = n };

    private static List<int> Numbers(IEnumerable<JsonNode> items) => items.Select(i => (int)i["n"]!).ToList();

    /// <summary>Сервер из памяти: отвечает заданным кодом, помнит принятые записи.</summary>
    private sealed class Server(Func<List<int>, HttpStatusCode> answer) : HttpMessageHandler
    {
        public List<int> Accepted { get; } = [];
        public int Requests { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests++;
            request.Headers.GetValues("X-Agent-Key").ShouldBe(["key"]);
            var numbers = Numbers(JsonNode.Parse(await request.Content!.ReadAsStringAsync(ct))!["items"]!.AsArray()!);
            var status = answer(numbers);
            if ((int)status == 0) throw new HttpRequestException("нет связи");
            if (status == HttpStatusCode.OK) Accepted.AddRange(numbers);
            return new HttpResponseMessage(status);
        }
    }

    private static Sender Sender(DiskQueue queue, Server server) =>
        new(queue, new HttpClient(server), new AgentConfig("http://toadflow", Guid.NewGuid(), "key"), "3.9.0", NullLogger.Instance);

    [Test]
    public async Task Order_BatchLimit_SurvivesRestart()
    {
        var queue = Queue();
        queue.Add(Enumerable.Range(0, 1200).Select(Item).ToList());
        _time.SetUtcNow(_time.GetUtcNow().AddDays(1));
        queue.Add([Item(1200)]);
        // Перезапуск: очередь читается с диска заново
        var server = new Server(_ => HttpStatusCode.OK);
        (await Sender(Queue(), server).SendAsync(default)).ShouldBeTrue();
        server.Accepted.ShouldBe(Enumerable.Range(0, 1201));
        server.Requests.ShouldBe(3); // 500, 500, 200 + 1
        Queue().Peek().ShouldBeNull();
    }

    [Test]
    [Arguments(0)]
    [Arguments(401)]
    [Arguments(404)]
    [Arguments(500)]
    [Arguments(503)]
    public async Task Unavailable_KeepsEverything_ThenSends(int status)
    {
        var queue = Queue();
        queue.Add([Item(1)]);
        queue.Add([Item(2)]);
        var up = false;
        var server = new Server(_ => up ? HttpStatusCode.OK : (HttpStatusCode)status);
        var sender = Sender(queue, server);
        (await sender.SendAsync(default)).ShouldBeFalse();
        server.Requests.ShouldBe(1);
        up = true;
        (await sender.SendAsync(default)).ShouldBeTrue();
        server.Accepted.ShouldBe([1, 2]);
    }

    /// <summary>Одна неверная запись не останавливает очередь и не уносит с собой соседние файлы.</summary>
    [Test]
    public async Task BadRequest_DropsOnlyGuiltyFile()
    {
        var queue = Queue();
        for (var i = 1; i <= 4; i++) queue.Add([Item(i)]);
        var server = new Server(items => items.Contains(3) ? HttpStatusCode.BadRequest : HttpStatusCode.OK);
        (await Sender(queue, server).SendAsync(default)).ShouldBeTrue();
        server.Accepted.ShouldBe([1, 2, 4]);
        queue.Peek().ShouldBeNull();
    }

    [Test]
    public async Task BrokenFile_Skipped()
    {
        var now = _time.GetUtcNow().UtcTicks;
        _temp.File($"{now + 1:D20}.json", "[{\"n\":");
        _temp.File($"{now + 2:D20}.json", "[{\"n\":2}]");
        _temp.File($"{now + 3:D20}.json.tmp", "[");
        var server = new Server(_ => HttpStatusCode.OK);
        (await Sender(Queue(), server).SendAsync(default)).ShouldBeTrue();
        server.Accepted.ShouldBe([2]);
    }

    [Test]
    public void Trim_OlderThanWeek_And_OverSize_OldestFirst()
    {
        var queue = Queue();
        queue.Add([Item(1)]);
        _time.Advance(TimeSpan.FromDays(5));
        queue.Add([Item(2)]);
        queue.Trim().ShouldBe(0);
        _time.Advance(TimeSpan.FromDays(3));
        queue.Trim().ShouldBe(1);
        Numbers(queue.Peek()!.Items).ShouldBe([2]);

        queue.Add([Item(3)]);
        Queue(maxBytes: 30).Trim().ShouldBe(1);
        Numbers(queue.Peek()!.Items).ShouldBe([3]);
    }

    /// <summary>Часы перевели назад: новые записи не становятся раньше старых.</summary>
    [Test]
    public void ClockBack_KeepsOrder()
    {
        var queue = Queue();
        queue.Add([Item(1)]);
        var back = new DiskQueue(_temp.Path, new FakeTimeProvider(_time.GetUtcNow().AddHours(-1)));
        queue.Add([Item(2)]);
        Numbers(queue.Peek()!.Items).ShouldBe([1, 2]);
        back.Peek().ShouldNotBeNull();
    }
}
