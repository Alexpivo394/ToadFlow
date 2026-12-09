using System.Net;
using Alexpivo394.Revit.Clash.Rules;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Contracts.Clash;
using ToadFlow.Server.Clash.Collisions;
using ToadFlow.Server.Clash.Parts;
using ToadFlow.Server.Tests.Infrastructure;
using static ToadFlow.Server.Tests.Infrastructure.ClashDraftFixtures;

namespace ToadFlow.Server.Tests;

/// <summary>Группы коллизий по проверке, паре наборов, паре разделов, уровню и модели: в проверке и в «Моих».</summary>
public class ClashKeyGroupsTests : ServerTest
{
    private sealed record Setup(HttpClient Admin, FakeAgent Agent, Guid PartId, string Ar, string Ov, Guid SetAr, Guid SetOv, string CheckArOv, string CheckArAr);

    private static Guid G(string discipline) => ConfigurationDefaults.DisciplineGroupId(discipline);

    private async Task<Setup> SetupAsync(Func<Setup, EngineHit[]> hits)
    {
        var admin = await AdminAsync();
        var agent = await FakeAgent.RegisterAsync(Server, admin);
        await agent.ConnectAsync("1.8.0", new InstalledRevitDto(2022, true));
        var partId = await PartAsync(Server, admin, agent, "POL_K1_AR.rvt", "POL_K1_OV.rvt");
        var draft = await admin.GetJsonAsync<DraftView>($"/api/clash/parts/{partId}/draft");
        var config = ConfigurationJson.Deserialize(draft.Configuration.GetRawText());
        var models = (await admin.GetJsonAsync<ClashPartView>($"/api/clash/parts/{partId}")).Models;
        var setup = new Setup(admin, agent, partId,
            models.Single(m => m.Discipline == "АР").ModelId.ToString("N"), models.Single(m => m.Discipline == "ОВ").ModelId.ToString("N"),
            config.Sets.Single(s => s.GroupId == G("АР")).Id, config.Sets.Single(s => s.GroupId == G("ОВ")).Id,
            DraftResultEndpoints.CheckKey(G("АР"), G("ОВ")), DraftResultEndpoints.CheckKey(G("АР"), G("АР")));

        var engine = EngineClient(Server);
        var start = await admin.PostJsonAsync($"/api/clash/parts/{partId}/approve", new { comment = (string?)null, run = true });
        start.StatusCode.ShouldBe(HttpStatusCode.OK, await start.Content.ReadAsStringAsync());
        var runId = (await (await engine.PostAsync("/api/engine/runs/claim", null)).ReadJsonAsync<EngineRunAssignment>()).RunId;
        (await PostApprovedResultAsync(engine, runId, 0, true, hits(setup).Select(h => h with { FingerprintA = 1, FingerprintB = 2 }).ToList(), Stats, [], []))
            .EnsureSuccessStatusCode();
        return setup;
    }

    /// <summary>Коллизия АР × ОВ между настоящими моделями части, в наборах «Все», в проверке АР × ОВ.</summary>
    private static EngineHit ArOv(Setup s, int i, float depth = 30, string? level = "Этаж 1", double z = 0) =>
        Hit(i, s.Ar, s.Ov, "АР", "ОВ", depth) with { SetsA = [s.SetAr], SetsB = [s.SetOv], LevelA = level, LevelB = level, Z = z, Checks = [s.CheckArOv] };

    private static Task<KeyGroupPage> GroupsAsync(HttpClient client, Guid partId, string query) =>
        client.GetJsonAsync<KeyGroupPage>($"/api/clash/parts/{partId}/approved/collisions?{query}");

    private static async Task<int> TotalAsync(HttpClient client, Guid partId, string query) =>
        (await client.GetJsonAsync<CollisionPage>($"/api/clash/parts/{partId}/approved/collisions?{query}")).Total;

    [Test]
    public async Task ByCheck_CollisionInTwoChecks_CountedInEach_CollisionsDistinct()
    {
        var s = await SetupAsync(s => [ArOv(s, 1, depth: 10), ArOv(s, 2, depth: 40) with { Checks = [s.CheckArOv, s.CheckArAr] }, ArOv(s, 3) with { Checks = [s.CheckArAr] }]);
        await using var _ = s.Agent;
        var summary = await s.Admin.GetJsonAsync<CollisionSummary>($"/api/clash/parts/{s.PartId}/approved/summary");

        var page = await GroupsAsync(s.Admin, s.PartId, "group=check");

        (page.By, page.Groups, page.Collisions).ShouldBe(("check", 2, 3));
        var order = summary.Checks.Select(c => c.Key).Where(k => k == s.CheckArOv || k == s.CheckArAr).ToList();
        page.Items.Select(g => g.Key).ShouldBe(order);
        var arOv = page.Items.Single(g => g.Key == s.CheckArOv);
        (arOv.Label, arOv.Count, arOv.MaxDepthMm).ShouldBe(("АР × ОВ", 2, 40f));
        page.Items.Single(g => g.Key == s.CheckArAr).Count.ShouldBe(2);
        (await TotalAsync(s.Admin, s.PartId, $"check={s.CheckArAr}")).ShouldBe(2);
    }

    [Test]
    public async Task ByLevel_CountsMatchLevelFilter_BottomUp_NoLevelLast()
    {
        var s = await SetupAsync(s =>
        [
            ArOv(s, 1, level: "Этаж 2", z: 5), ArOv(s, 2, z: 1) with { LevelA = "Этаж 1", LevelB = "Этаж 2" }, ArOv(s, 3, level: null, z: 0),
            ArOv(s, 4, level: "Этаж 1", z: 2)
        ]);
        await using var _ = s.Agent;

        var page = await GroupsAsync(s.Admin, s.PartId, "group=level");

        page.Items.Select(g => (g.Key, g.Label, g.Count)).ShouldBe([("Этаж 1", "Этаж 1", 2), ("Этаж 2", "Этаж 2", 2), ("-", "Без уровня", 1)]);
        page.Collisions.ShouldBe(4);
        foreach (var group in page.Items)
            (await TotalAsync(s.Admin, s.PartId, $"level={Uri.EscapeDataString(group.Key)}")).ShouldBe(group.Count);
    }

    [Test]
    public async Task ByPair_KeysAreFilterValues()
    {
        var s = await SetupAsync(s => [ArOv(s, 1), ArOv(s, 2), Hit(3, s.Ar, s.Ar, "АР", "АР") with { Checks = [s.CheckArAr] }]);
        await using var _ = s.Agent;

        var page = await GroupsAsync(s.Admin, s.PartId, "group=pair");

        page.Groups.ShouldBe(2);
        foreach (var group in page.Items)
            (await TotalAsync(s.Admin, s.PartId, $"pair={Uri.EscapeDataString(group.Key)}")).ShouldBe(group.Count);
        page.Items.Single(g => g.Count == 2).Label.ShouldBe("АР × ОВ");
    }

    [Test]
    public async Task ByModel_KeyIsName_FilterReturnsGroupRows()
    {
        var s = await SetupAsync(s => [ArOv(s, 1), ArOv(s, 2), Hit(3, s.Ar, s.Ar, "АР", "АР")]);
        await using var _ = s.Agent;

        var page = await GroupsAsync(s.Admin, s.PartId, "group=model");

        page.Items.Select(g => (g.Key, g.Count)).ShouldBe([("POL_K1_AR.rvt", 3), ("POL_K1_OV.rvt", 2)]);
        (await TotalAsync(s.Admin, s.PartId, "model=POL_K1_OV.rvt")).ShouldBe(2);
    }

    [Test]
    public async Task BySetPair_WithoutCheck_400()
    {
        var s = await SetupAsync(s => [ArOv(s, 1)]);
        await using var _ = s.Agent;

        var response = await s.Admin.GetAsync($"/api/clash/parts/{s.PartId}/approved/collisions?group=setpair");

        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync()).ShouldContain(KeyGroups.NeedCheck);
    }

    [Test]
    public async Task BySetPair_KeyFiltersRows()
    {
        var s = await SetupAsync(s => [ArOv(s, 1), ArOv(s, 2)]);
        await using var _ = s.Agent;

        var page = await GroupsAsync(s.Admin, s.PartId, $"group=setpair&check={s.CheckArOv}");

        var group = page.Items.ShouldHaveSingleItem();
        (group.Key, group.Label, group.Count).ShouldBe(($"{s.SetAr:N}|{s.SetOv:N}", "Все × Все", 2));
        (await TotalAsync(s.Admin, s.PartId, $"check={s.CheckArOv}&setpair={Uri.EscapeDataString(group.Key)}")).ShouldBe(2);
        (await TotalAsync(s.Admin, s.PartId, $"check={s.CheckArOv}&setpair={Guid.NewGuid():N}|{Guid.NewGuid():N}")).ShouldBe(0);
    }

    [Test]
    public async Task My_ByCheck_GroupsAndFilters()
    {
        var s = await SetupAsync(s => [ArOv(s, 1), ArOv(s, 2) with { Checks = [s.CheckArOv, s.CheckArAr] }]);
        await using var _ = s.Agent;
        var ov = await ClientAsync(UserRole.Designer, "ОВ");

        var page = await ov.GetJsonAsync<KeyGroupPage>("/api/clash/my?group=check&scope=all");

        page.Items.Select(g => (g.Label, g.Count)).ShouldBe([("АР × ОВ", 2), ("АР × АР", 1)], ignoreOrder: true);
        (await ov.GetJsonAsync<MyCollisionPage>($"/api/clash/my?scope=all&check={s.CheckArAr}")).Total.ShouldBe(1);
        (await ov.GetAsync("/api/clash/my?group=setpair")).StatusCode.ShouldBe(HttpStatusCode.BadRequest);
    }

    [Test]
    public async Task Bulk_ByFilter_WithSetPair_ChangesOnlyGroup()
    {
        // №2 — в той же проверке, но без набора АР: другая пара наборов.
        var s = await SetupAsync(s => [ArOv(s, 1), ArOv(s, 2) with { SetsA = [] }, ArOv(s, 3) with { Checks = [s.CheckArAr] }]);
        await using var _ = s.Agent;

        var response = await s.Admin.PostJsonAsync("/api/clash/collisions/bulk", new
        {
            partId = s.PartId, action = "FixedPending", filter = new { check = s.CheckArOv, setPair = $"{s.SetAr:N}|{s.SetOv:N}" }, expectedCount = 1
        });

        response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        (await response.ReadJsonAsync<BulkResult>()).Done.ShouldBe(1);
        (await TotalAsync(s.Admin, s.PartId, "status=FixedPending")).ShouldBe(1);
    }
}
