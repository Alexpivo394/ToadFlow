using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Time.Testing;
using System.Text;
using Alexpivo394.Revit.Clash.Rules;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Contracts.Clash;
using ToadFlow.Server.Clash;
using ToadFlow.Server.Clash.Collisions;
using ToadFlow.Server.Clash.Parts;
using ToadFlow.Server.Clash.Plugin;
using ToadFlow.Server.Tests.Infrastructure;
using static ToadFlow.Server.Tests.Infrastructure.ClashDraftFixtures;

namespace ToadFlow.Server.Tests;

/// <summary>
///     Плагин «Коллизии»: коллизии открытой модели по всем утверждённым частям. Своя сторона — по модели, а не по разделам
///     пользователя; «мне править» сначала, потом порядок отчёта.
/// </summary>
public class ClashModelCollisionsTests : ServerTest
{
    private readonly FakeTimeProvider _time = new(DateTimeOffset.UtcNow);

    public ClashModelCollisionsTests() => Time = _time;

    private sealed record Setup(HttpClient Admin, FakeAgent Agent, Guid PartId, HttpClient Engine, string Ar, string Ov, string Kr);

    private async Task<Setup> SetupAsync()
    {
        var admin = await AdminAsync();
        var agent = await FakeAgent.RegisterAsync(Server, admin);
        await agent.ConnectAsync("1.8.0", new InstalledRevitDto(2022, true));
        var partId = await PartAsync(Server, admin, agent, "POL_K1_AR.rvt", "POL_K1_OV.rvt", "POL_K1_KR.rvt");
        var models = await admin.GetJsonAsync<ClashModelView[]>("/api/clash/models");
        string Key(string name) => models.Single(m => m.Name == name).Id.ToString("N");
        return new Setup(admin, agent, partId, EngineClient(Server), Key("POL_K1_AR.rvt"), Key("POL_K1_OV.rvt"), Key("POL_K1_KR.rvt"));
    }

    private static async Task RunAsync(Setup setup, IReadOnlyList<EngineHit> hits, Guid? partId = null, bool approve = true)
    {
        var part = partId ?? setup.PartId;
        var approved = approve
            ? await setup.Admin.PostJsonAsync($"/api/clash/parts/{part}/approve", new { comment = (string?)null, run = true })
            : await setup.Admin.PostAsync($"/api/clash/parts/{part}/approved/run", null);
        approved.StatusCode.ShouldBe(HttpStatusCode.OK, await approved.Content.ReadAsStringAsync());
        var runId = (await (await setup.Engine.PostAsync("/api/engine/runs/claim", null)).ReadJsonAsync<EngineRunAssignment>()).RunId;
        (await PostApprovedResultAsync(setup.Engine, runId, 0, true, hits.Select(h => h with { FingerprintA = 1, FingerprintB = 2 }).ToList(), Stats, [], []))
            .EnsureSuccessStatusCode();
    }

    /// <summary>КР × ОВ: сторона A — КР, B — ОВ.</summary>
    private static EngineHit KrOv(Setup s, int i, string? level = "Этаж 1", double z = 0) =>
        Hit(i, s.Kr, s.Ov, "КР", "ОВ") with { LevelA = level, LevelB = level, Z = z };

    private static EngineHit ArOv(Setup s, int i, string? level = "Этаж 1", double z = 0) =>
        Hit(i, s.Ar, s.Ov, "АР", "ОВ") with { LevelA = level, LevelB = level, Z = z };

    private static Task<ModelCollisionPage> PageAsync(HttpClient client, string key, string query = "") =>
        client.GetJsonAsync<ModelCollisionPage>($"/api/clash/models/{key}/collisions{query}");

    private static Task AssignAsync(Setup s, Guid id, string assignee) =>
        s.Admin.PostJsonAsync($"/api/clash/collisions/{id}/assignee", new { assignee, note = "тест" }).ContinueWith(t => t.Result.EnsureSuccessStatusCode());

    private static async Task<Guid> IdAsync(Setup s, int number) =>
        (await PageAsync(s.Admin, s.Ov, "?status=all&pageSize=500")).Items.Single(r => r.Collision.Number == number).Collision.Id;

    [Test]
    public async Task ModelCollisions_SideByModel()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1)]);

        var ov = (await PageAsync(s.Admin, s.Ov)).Items.ShouldHaveSingleItem();
        var kr = (await PageAsync(s.Admin, s.Kr)).Items.ShouldHaveSingleItem();

        (ov.Side, kr.Side).ShouldBe(("B", "A"));
        (ov.PartId, ov.MineToFix).ShouldBe((s.PartId, true));
        ov.PartName.ShouldStartWith("Часть");
        (await PageAsync(s.Admin, s.Ar)).Total.ShouldBe(0);
    }

    [Test]
    public async Task ModelCollisions_MineFirst_ThenPairLevelNumber()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2), KrOv(s, 3), ArOv(s, 4), KrOv(s, 5, "Этаж 2", 3000), KrOv(s, 6, "Этаж 0", -3000)]);
        await AssignAsync(s, await IdAsync(s, 1), "SideA"); // правит КР — для ОВ «другая сторона»
        await AssignAsync(s, await IdAsync(s, 2), "SideB"); // правит ОВ

        var page = await PageAsync(s.Admin, s.Ov);

        // «мои»: пара АР × ОВ раньше КР × ОВ (справочник), внутри пары — Этаж 0, Этаж 1, Этаж 2, потом №; «другая сторона» — последней
        page.Items.Select(r => r.Collision.Number).ShouldBe([4, 6, 2, 3, 5, 1]);
        page.Items.Select(r => r.MineToFix).ShouldBe([true, true, true, true, true, false]);
        (page.Total, page.Mine, page.Other).ShouldBe((6, 5, 1));
    }

    [Test]
    public async Task ModelCollisions_GroupFilter()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2), KrOv(s, 3)]);
        await AssignAsync(s, await IdAsync(s, 1), "SideA");

        var mine = await PageAsync(s.Admin, s.Ov, "?group=mine");
        var other = await PageAsync(s.Admin, s.Ov, "?group=other");

        mine.Items.Select(r => r.Collision.Number).ShouldBe([2, 3]);
        other.Items.Select(r => r.Collision.Number).ShouldBe([1]);
        (mine.Total, mine.Mine, mine.Other).ShouldBe((2, 2, 1));
        (other.Total, other.Mine, other.Other).ShouldBe((1, 2, 1));
        var taken = other.Items.Single();
        (taken.TakenBy, taken.TakenAt).ShouldNotBe((null, null));
        (await PageAsync(s.Admin, s.Kr, "?group=mine")).Items.Select(r => r.Collision.Number).ShouldBe([1, 2, 3]);
    }

    [Test]
    public async Task ModelCollisions_CoordinatorWithoutDisciplines_SeesModelSide()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2)]);
        await AssignAsync(s, await IdAsync(s, 1), "SideA");

        foreach (var client in new[] { await ClientAsync(UserRole.Operator), await ClientAsync(UserRole.Designer), await ClientAsync(UserRole.Viewer) })
        {
            var page = await PageAsync(client, s.Ov);
            page.Items.Select(r => (r.Collision.Number, r.MineToFix, r.Side)).ShouldBe([(2, true, "B"), (1, false, "B")]);
        }
    }

    [Test]
    public async Task ModelCollisions_SameModelBothSides_OneRowMine()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [Hit(1, s.Ov, s.Ov, "ОВ", "ОВ"), Hit(2, s.Ov, s.Ov, "ОВ", "ОВ")]);
        await AssignAsync(s, await IdAsync(s, 1), "SideA");
        await AssignAsync(s, await IdAsync(s, 2), "SideB");

        var page = await PageAsync(s.Admin, s.Ov);

        page.Items.Select(r => (r.Collision.Number, r.Side, r.MineToFix)).ShouldBe([(1, "AB", true), (2, "AB", true)]);
        (page.Total, page.Mine, page.Other).ShouldBe((2, 2, 0));
    }

    [Test]
    public async Task ModelCollisions_OnlyApprovedParts()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1)]);
        await DbAsync(db => db.Set<ClashPart>().Where(p => p.Id == s.PartId).ExecuteUpdateAsync(p => p.SetProperty(x => x.ApprovedVersion, (int?)null)));

        var page = await PageAsync(s.Admin, s.Ov);

        (page.Total, page.Items.Count, page.Mine, page.Other).ShouldBe((0, 0, 0, 0));
    }

    [Test]
    public async Task ModelCollisions_Facets_IgnoreOwnFilter()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2, "Этаж 2", 3000), ArOv(s, 3), ArOv(s, 4, null)]);
        var all = await PageAsync(s.Admin, s.Ov);
        var krOv = all.Facets.Pairs.Single(p => p.Label == "КР × ОВ").Value;

        var byPair = await PageAsync(s.Admin, s.Ov, "?pair=" + Uri.EscapeDataString(krOv));

        all.Facets.Pairs.Select(p => (p.Label, p.Count)).ShouldBe([("АР × ОВ", 2), ("КР × ОВ", 2)]);
        byPair.Items.Select(r => r.Collision.Number).ShouldBe([1, 2]);
        byPair.Facets.Pairs.Select(p => (p.Label, p.Count)).ShouldBe([("АР × ОВ", 2), ("КР × ОВ", 2)]);
        byPair.Facets.Levels.Select(l => (l.Value, l.Label, l.Count)).ShouldBe([("Этаж 1", "Этаж 1", 1), ("Этаж 2", "Этаж 2", 1)]);
        all.Facets.Levels.Select(l => (l.Value, l.Count)).ShouldBe([("Этаж 1", 2), ("Этаж 2", 1), (CollisionLevel.None, 1)]);
        all.Facets.Levels.Last().Label.ShouldBe("Без уровня");

        var byLevel = await PageAsync(s.Admin, s.Ov, "?level=" + Uri.EscapeDataString("Этаж 2"));
        byLevel.Items.Select(r => r.Collision.Number).ShouldBe([2]);
        byLevel.Facets.Levels.Select(l => l.Count).Sum().ShouldBe(4);
        byLevel.Facets.Pairs.Select(p => (p.Label, p.Count)).ShouldBe([("КР × ОВ", 1)]);
        (await PageAsync(s.Admin, s.Ov, "?level=-")).Items.Select(r => r.Collision.Number).ShouldBe([4]);
    }

    [Test]
    public async Task ModelCollisions_Search_ByNumberElementIdUniqueId()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2), KrOv(s, 3)]);

        (await PageAsync(s.Admin, s.Ov, "?q=2")).Items.Select(r => r.Collision.Number).ShouldBe([2]);
        (await PageAsync(s.Admin, s.Ov, "?q=100003")).Items.Select(r => r.Collision.Number).ShouldBe([3]);
        (await PageAsync(s.Admin, s.Ov, "?q=ua-1")).Items.Select(r => r.Collision.Number).ShouldBe([1]);
        (await PageAsync(s.Admin, s.Ov, "?q=ub-3")).Items.Select(r => r.Collision.Number).ShouldBe([3]);
    }

    [Test]
    public async Task ModelCollisions_StatusDefaultOpen_FakeOnRequest()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2)]);
        (await s.Admin.PostJsonAsync($"/api/clash/collisions/{await IdAsync(s, 2)}/status", new { status = "Fake", note = "Гильза" })).EnsureSuccessStatusCode();

        var open = await PageAsync(s.Admin, s.Ov);

        open.Items.Select(r => r.Collision.Number).ShouldBe([1]);
        (await PageAsync(s.Admin, s.Ov, "?status=fake")).Items.Select(r => r.Collision.Number).ShouldBe([2]);
        (await PageAsync(s.Admin, s.Ov, "?status=all")).Total.ShouldBe(2);
        open.Facets.Statuses.Select(f => (f.Value, f.Count)).ShouldBe([("open", 1), ("fake", 1), ("fixed", 0), ("all", 2)]);
    }

    [Test]
    public async Task ModelCollisions_Paging()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, Enumerable.Range(1, 5).Select(i => KrOv(s, i)).ToList());

        var second = await PageAsync(s.Admin, s.Ov, "?page=2&pageSize=2");

        second.Total.ShouldBe(5);
        second.Items.Select(r => r.Collision.Number).ShouldBe([3, 4]);
    }

    /// <summary>
    ///     «Новых с прошлого захода» — открытые коллизии модели, найденные или вернувшиеся после прошлой отметки захода
    ///     пользователя, как в «Моих»; фильтры списка на число не влияют.
    /// </summary>
    [Test]
    public async Task ModelCollisions_NewSinceVisit()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), ArOv(s, 2)]);

        (await s.Admin.PostAsync("/api/clash/my/visit", null)).EnsureSuccessStatusCode();
        (await PageAsync(s.Admin, s.Ov, "?pair=nothing")).NewSinceVisit.ShouldBe(2); // захода не было — последние 7 дней

        _time.Advance(TimeSpan.FromHours(1));
        (await s.Admin.PostAsync("/api/clash/my/visit", null)).EnsureSuccessStatusCode();
        (await PageAsync(s.Admin, s.Ov)).NewSinceVisit.ShouldBe(0);

        _time.Advance(TimeSpan.FromMinutes(5));
        await RunAsync(s, [KrOv(s, 1), ArOv(s, 2), KrOv(s, 3)], approve: false);
        (await PageAsync(s.Admin, s.Ov)).NewSinceVisit.ShouldBe(1);
        (await PageAsync(s.Admin, s.Ar)).NewSinceVisit.ShouldBe(0);
    }

    /// <summary>«Новые для меня» в плагине: по отметке просмотра карточки; <c>since=unseen</c> оставляет только их, строка помечена.</summary>
    [Test]
    public async Task ModelCollisions_SinceUnseen_NewForMe()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), ArOv(s, 2)]);
        _time.Advance(TimeSpan.FromMinutes(1));
        (await s.Admin.PostAsync($"/api/clash/collisions/{await IdAsync(s, 1)}/seen", null)).EnsureSuccessStatusCode();

        var page = await PageAsync(s.Admin, s.Ov, "?since=unseen");

        page.NewForMe.ShouldBe(1);
        page.Items.ShouldHaveSingleItem().Collision.Number.ShouldBe(2);
        page.Items.Single().Unseen.ShouldBeTrue();
        (await PageAsync(s.Admin, s.Ov)).Items.Single(r => r.Collision.Number == 1).Unseen.ShouldBeFalse();
    }

    /// <summary>Вторая часть («Корпус 2») из тех же моделей: с черновиком; первая переименована в «Корпус 1».</summary>
    private async Task<Guid> SecondPartAsync(Setup s)
    {
        await DbAsync(db => db.Set<ClashPart>().Where(p => p.Id == s.PartId).ExecuteUpdateAsync(p => p.SetProperty(x => x.Name, "Корпус 1")));
        var known = await s.Admin.GetJsonAsync<ClashModelView[]>("/api/clash/models");
        var part = await (await s.Admin.PostJsonAsync("/api/clash/parts", new { name = "Корпус 2" })).ReadJsonAsync<ClashPartView>();
        var ids = new[] { s.Ar, s.Ov, s.Kr }.Select(k => known.Single(m => m.Id.ToString("N") == k).Id);
        (await s.Admin.PutJsonAsync($"/api/clash/parts/{part.Id}/models", ids.Select(id => new { modelId = id, disciplineOverride = (string?)null }).ToArray()))
            .EnsureSuccessStatusCode();
        var disciplines = (await s.Admin.GetJsonAsync<DraftView>($"/api/clash/parts/{part.Id}/draft")).Disciplines;
        var any = new Condition(new PropertyRef(PropertyKind.Category), ConditionOperator.IsNotEmpty, null);
        var config = ConfigurationDefaults.FromDisciplines(disciplines.Select(d => new DisciplineSet(Guid.NewGuid(), d, "Все", [new ConditionGroup([any])])).ToList(), [], []);
        (await s.Admin.PutAsync($"/api/clash/parts/{part.Id}/draft", new StringContent(ConfigurationJson.Serialize(config), Encoding.UTF8, "application/json")))
            .EnsureSuccessStatusCode();
        (await s.Admin.PostAsync($"/api/clash/parts/{part.Id}/draft/matrix/fill", null)).EnsureSuccessStatusCode();
        return part.Id;
    }

    /// <summary>В «Корпусе 1» КР×ОВ №1 и АР×ОВ №2, в «Корпусе 2» КР×ОВ №1 (другой этаж).</summary>
    private async Task<(Setup S, Guid Part2)> TwoPartsAsync()
    {
        var s = await SetupAsync();
        var part2 = await SecondPartAsync(s);
        await RunAsync(s, [KrOv(s, 1), ArOv(s, 2)]);
        await RunAsync(s, [KrOv(s, 1, "Этаж 2", 3000)], part2);
        return (s, part2);
    }

    [Test]
    public async Task Page_PartGiven_OnlyThatPart()
    {
        var (s, part2) = await TwoPartsAsync();
        await using var _ = s.Agent;

        var all = await PageAsync(s.Admin, s.Ov);
        var second = await PageAsync(s.Admin, s.Ov, $"?part={part2}");

        all.Items.Select(r => r.PartId).Distinct().Count().ShouldBe(2);
        second.Items.ShouldHaveSingleItem().PartId.ShouldBe(part2);
        second.Items.Single().PartName.ShouldBe("Корпус 2");
        (await PageAsync(s.Admin, s.Ov, $"?part={s.PartId:N}")).Items.Select(r => r.PartId).ShouldAllBe(id => id == s.PartId);
    }

    [Test]
    public async Task Page_PartGiven_CountersWithinPart()
    {
        var (s, part2) = await TwoPartsAsync();
        await using var _ = s.Agent;
        await AssignAsync(s, (await PageAsync(s.Admin, s.Ov, "?part=" + s.PartId)).Items.Single(r => r.Collision.Number == 1).Collision.Id, "SideA");

        var first = await PageAsync(s.Admin, s.Ov, "?part=" + s.PartId);
        var second = await PageAsync(s.Admin, s.Ov, "?part=" + part2);

        (first.Total, first.Mine, first.Other, first.NewForMe).ShouldBe((2, 1, 1, 2));
        first.Facets.Pairs.Select(p => (p.Label, p.Count)).ShouldBe([("АР × ОВ", 1), ("КР × ОВ", 1)]);
        first.Facets.Levels.Select(l => (l.Value, l.Count)).ShouldBe([("Этаж 1", 2)]);
        (second.Total, second.Mine, second.Other, second.NewForMe).ShouldBe((1, 1, 0, 1));
        second.Facets.Pairs.Select(p => (p.Label, p.Count)).ShouldBe([("КР × ОВ", 1)]);
        second.Facets.Levels.Select(l => (l.Value, l.Count)).ShouldBe([("Этаж 2", 1)]);
    }

    [Test]
    public async Task Page_PartsFacet_CountsIgnorePartButApplyOtherFilters()
    {
        var (s, part2) = await TwoPartsAsync();
        await using var _ = s.Agent;
        var id = (await PageAsync(s.Admin, s.Ov, "?part=" + part2)).Items.Single().Collision.Id;
        (await s.Admin.PostJsonAsync($"/api/clash/collisions/{id}/status", new { status = "Fake", note = "Гильза" })).EnsureSuccessStatusCode();

        var open = await PageAsync(s.Admin, s.Ov, "?part=" + part2);
        var fake = await PageAsync(s.Admin, s.Ov, "?status=fake");

        open.Facets.Parts.Select(p => (p.Label, p.Count)).ShouldBe([("Корпус 1", 2), ("Корпус 2", 0)]);
        open.Facets.Parts.Single(p => p.Label == "Корпус 2").Value.ShouldBe(part2.ToString());
        fake.Facets.Parts.Select(p => (p.Label, p.Count)).ShouldBe([("Корпус 1", 0), ("Корпус 2", 1)]);
    }

    [Test]
    public async Task Page_UnknownPart_EmptyNotError()
    {
        var (s, _) = await TwoPartsAsync();
        await using var _ = s.Agent;

        var page = await PageAsync(s.Admin, s.Ov, "?part=" + Guid.NewGuid());

        (page.Total, page.Mine, page.Other, page.Items.Count).ShouldBe((0, 0, 0, 0));
    }

    [Test]
    public async Task Page_NoPart_SameAsBefore()
    {
        var (s, _) = await TwoPartsAsync();
        await using var _ = s.Agent;

        var page = await PageAsync(s.Admin, s.Ov);

        page.Total.ShouldBe(3);
        page.Facets.Parts.Select(p => (p.Label, p.Count)).ShouldBe([("Корпус 1", 2), ("Корпус 2", 1)]);
    }

    [Test]
    public async Task ModelCollisions_UnknownKey_404()
    {
        var admin = await AdminAsync();

        (await admin.GetAsync($"/api/clash/models/{Guid.NewGuid():N}/collisions")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await admin.GetAsync("/api/clash/models/not-a-key/collisions")).StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }
    private static string Check(string a, string b) => DraftResultEndpoints.CheckKey(ConfigurationDefaults.DisciplineGroupId(a), ConfigurationDefaults.DisciplineGroupId(b));

    [Test]
    public async Task Page_NoNewParams_NoGroups()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1)]);

        var page = await PageAsync(s.Admin, s.Ov);

        page.Groups.ShouldBeNull();
        page.Items.ShouldHaveSingleItem().GroupKey.ShouldBeNull();
    }

    [Test]
    public async Task Page_GroupByPair_RowsOrderedAndLabelled()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), ArOv(s, 2), KrOv(s, 3), ArOv(s, 4)]);

        var page = await PageAsync(s.Admin, s.Ov, "?groupBy=pair");

        page.Groups!.Select(g => g.Count).Sum().ShouldBe(4);
        page.Groups!.Count.ShouldBe(2);
        var order = page.Groups!.Select(g => g.Key).ToList();
        page.Items.Select(r => r.GroupKey).ShouldBe(page.Items.Select(r => r.GroupKey).OrderBy(k => order.IndexOf(k!)).ToList());
        page.Items.Where(r => r.Collision.Number is 1 or 3).Select(r => r.GroupLabel).Distinct().ShouldHaveSingleItem().ShouldNotBeNull().ShouldContain("КР");
    }

    [Test]
    public async Task Page_FilterByCheckModelCategory()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1) with { Checks = [Check("КР", "ОВ")] }, ArOv(s, 2) with { Checks = [Check("АР", "ОВ")], CategoryA = "OST_Doors" }, ArOv(s, 3) with { Checks = [Check("АР", "ОВ")] }]);

        (await PageAsync(s.Admin, s.Ov, $"?check={Check("АР", "ОВ")}")).Total.ShouldBe(2);
        (await PageAsync(s.Admin, s.Ov, "?model=POL_K1_KR.rvt")).Items.ShouldHaveSingleItem().Collision.Number.ShouldBe(1);
        (await PageAsync(s.Admin, s.Ov, "?category=OST_Doors")).Items.ShouldHaveSingleItem().Collision.Number.ShouldBe(2);
    }

    [Test]
    public async Task Page_Facets_ChecksModelsCategories_IgnoreOwnFilter()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1) with { Checks = [Check("КР", "ОВ")] }, ArOv(s, 2) with { Checks = [Check("АР", "ОВ")] }, ArOv(s, 3) with { Checks = [Check("АР", "ОВ")] }]);

        var facets = (await PageAsync(s.Admin, s.Ov, "?model=POL_K1_AR.rvt")).Facets;

        facets.Models!.Select(m => (m.Value, m.Count)).ShouldBe([("POL_K1_AR.rvt", 2), ("POL_K1_KR.rvt", 1)]);
        facets.Checks!.Select(c => (c.Label, c.Count)).ShouldBe([("АР × ОВ", 2)]);
        facets.Categories!.Select(c => c.Value).ShouldContain("OST_Walls");
    }

    [Test]
    public async Task Page_StuckDays_OnlyStuck()
    {
        var s = await SetupAsync();
        await using var _ = s.Agent;
        await RunAsync(s, [KrOv(s, 1), KrOv(s, 2)]);
        _time.Advance(TimeSpan.FromDays(20));
        await AssignAsync(s, await IdAsync(s, 2), "SideA");

        var page = await PageAsync(s.Admin, s.Ov, "?stuckDays=14");

        page.Items.ShouldHaveSingleItem().Collision.Number.ShouldBe(1);
    }
}
