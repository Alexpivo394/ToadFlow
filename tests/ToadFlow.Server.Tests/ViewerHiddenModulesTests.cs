using System.Net;
using System.Text.Json;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Server.Data.Entities;
using ToadFlow.Server.Overview;
using ToadFlow.Server.Runs;
using ToadFlow.Server.Tests.Infrastructure;

namespace ToadFlow.Server.Tests;

/// <summary>Наблюдатель не видит «Выгрузку», «Семейства», «Ферму» и «Администрирование» — ни маршрутов, ни строк в общих списках.</summary>
public class ViewerHiddenModulesTests : ServerTest
{
    public ViewerHiddenModulesTests() => Services = FamiliesFixtures.WithoutScanLoop;

    [Test]
    public async Task Viewer_HiddenSpacesRoutes_Forbidden()
    {
        var viewer = await ClientAsync(UserRole.Viewer);
        var coordinator = await ClientAsync(UserRole.Operator);
        var designer = await ClientAsync(UserRole.Designer);

        string[] hidden = ["/api/export/presets", "/api/families/settings", "/api/families/search", "/api/families/requests", "/api/events", "/api/naming",
            "/api/farm/summary", "/api/server"];
        foreach (var url in hidden)
        {
            (await viewer.GetAsync(url)).StatusCode.ShouldBe(HttpStatusCode.Forbidden, url);
            (await coordinator.GetAsync(url)).StatusCode.ShouldBe(HttpStatusCode.OK, url);
        }

        // Проектировщику каталог и заявки остаются.
        (await designer.GetAsync("/api/families/search")).StatusCode.ShouldBe(HttpStatusCode.OK);
        // «Обзору», LOI и коллизиям Наблюдателя нужно это — открыто.
        foreach (var url in new[] { "/api/overview", "/api/overview/feed", "/api/agents", "/api/sources", "/api/settings", "/api/modules", "/api/me/today" })
            (await viewer.GetAsync(url)).StatusCode.ShouldBe(HttpStatusCode.OK, url);
    }

    [Test]
    public async Task Viewer_DoesNotSeeExportSchedulesRunsAndJobs()
    {
        var admin = await AdminAsync();
        var viewer = await ClientAsync(UserRole.Viewer);
        var schedule = await ScheduleApi.CreateAsync(admin, ScheduleApi.Body(await ScheduleApi.SourceAsync(admin), await ScheduleApi.DefaultPresetAsync(admin)));
        var runId = Guid.NewGuid();
        var jobId = Guid.NewGuid();
        var farmRunId = Guid.NewGuid();
        await DbAsync(async db =>
        {
            db.Runs.Add(new Run { Id = runId, ScheduleId = schedule.Id, ModuleName = "export", Name = "ЖК Север", State = RunState.Completed,
                CreatedAt = DateTimeOffset.UtcNow, FinishedAt = DateTimeOffset.UtcNow });
            db.Runs.Add(new Run { Id = farmRunId, ModuleName = null, Name = "Ферма", State = RunState.Completed, CreatedAt = DateTimeOffset.UtcNow });
            db.Jobs.Add(new Job { Id = jobId, RunId = runId, Status = JobStatus.Failed, ModuleKind = "export", ModelName = "АР.rvt", CreatedAt = DateTimeOffset.UtcNow,
                FinishedAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
        });

        (await viewer.GetJsonAsync<List<ScheduleView>>("/api/schedules")).ShouldBeEmpty();
        (await viewer.GetJsonAsync<List<ScheduleView>>("/api/schedules?module=export")).ShouldBeEmpty();
        (await viewer.GetAsync($"/api/schedules/{schedule.Id}")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await viewer.GetAsync($"/api/schedules/{schedule.Id}/changes")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await viewer.PostAsync($"/api/schedules/{schedule.Id}/follow", null)).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await viewer.GetJsonAsync<Page<RunRow>>("/api/runs")).Total.ShouldBe(0);
        (await viewer.GetJsonAsync<Page<RunRow>>("/api/runs?module=export")).Total.ShouldBe(0);
        (await viewer.GetJsonAsync<Page<JobRow>>("/api/jobs")).Total.ShouldBe(0);
        (await viewer.GetAsync($"/api/runs/{runId}")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        (await viewer.GetAsync($"/api/runs/{farmRunId}")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        (await viewer.GetAsync($"/api/jobs/{jobId}/log")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        (await viewer.GetAsync($"/api/jobs/{jobId}/log.txt")).StatusCode.ShouldBe(HttpStatusCode.Forbidden);

        // «Обзор», лента и «Для вас»: ни плиток, ни строк выгрузки и семейств.
        await DbAsync(async db =>
        {
            db.SystemEvents.Add(new SystemEvent { At = DateTimeOffset.UtcNow, ActorKind = ActorKind.System, ActorName = "система", Kind = "CatalogChanged",
                Text = "Семейства: опубликовано «Дверь»" });
            await db.SaveChangesAsync();
        });
        using var overview = JsonDocument.Parse(await viewer.GetStringAsync("/api/overview"));
        var tiles = overview.RootElement.GetProperty("tiles").EnumerateArray().Select(t => t.GetProperty("module").GetString()).ToList();
        tiles.ShouldNotContain("export");
        tiles.ShouldNotContain("families");
        overview.RootElement.GetProperty("attention").EnumerateArray().Select(a => a.GetProperty("module").GetString()).ShouldNotContain("export");
        var feed = await viewer.GetJsonAsync<FeedItem[]>("/api/overview/feed");
        feed.ShouldNotContain(f => f.Module == "export" || f.Module == "families");

        // Координатор видит всё, как раньше.
        var coordinator = await ClientAsync(UserRole.Operator);
        (await coordinator.GetJsonAsync<List<ScheduleView>>("/api/schedules")).ShouldHaveSingleItem();
        (await coordinator.GetJsonAsync<Page<RunRow>>("/api/runs")).Total.ShouldBe(2);
        (await coordinator.GetAsync($"/api/runs/{runId}")).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await coordinator.GetAsync($"/api/jobs/{jobId}/log")).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await coordinator.GetJsonAsync<FeedItem[]>("/api/overview/feed")).ShouldContain(f => f.Module == "export");
        (await coordinator.GetJsonAsync<FeedItem[]>("/api/overview/feed")).ShouldContain(f => f.Module == "families");
    }
}
