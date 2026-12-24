using System.Net;
using System.Text;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Shouldly;
using ToadFlow.Contracts;
using ToadFlow.Server.Auth;
using ToadFlow.Server.Tests.Infrastructure;

namespace ToadFlow.Server.Tests;

/// <summary>Наблюдатель ничего не меняет, кроме отработки коллизий: остальные изменяющие маршруты API ему запрещены. Новые маршруты попадают сюда сами.</summary>
public class AuthorizationMatrixTests : ServerTest
{
    private static readonly string[] Open = ["/api/auth/login", "/api/auth/refresh", "/api/auth/logout", "/api/auth/register", "/api/agents/register", "/api/agents/check-code",
        "/api/revit-server-agent/register", "/api/revit-server-agent/check-code"];

    /// <summary>
    ///     Доступно и наблюдателю: свой профиль, своя отметка захода в «Мои коллизии», свои токены доступа и предпросмотры разбора имён и
    ///     профилей моделей — они ничего не сохраняют, POST только из-за тела запроса. Свой архив выгрузки отчёта: выгрузка
    ///     открыта любой роли.
    /// </summary>
    private static readonly string[] Personal =
        ["/api/auth/tokens", "/api/auth/tokens/current", "/api/auth/tokens/{id:guid}", "/api/profile", "/api/profile/password", "/api/naming/preview", "/api/loi/routing/preview",
         "/api/clash/parts/{id:guid}/preview", "/api/clash/parts/{id:guid}/values", "/api/clash/parts/{id:guid}/unassigned", "/api/clash/parts/{id:guid}/draft/sets/preview/batch",
         "/api/clash/parts/{id:guid}/presence", "/api/clash/my/visit", "/api/clash/collisions/{id:guid}/seen", "/api/clash/reports/{runId:guid}/archive", "/api/clash/report-archives/{id:guid}",
         "/api/families/project-status", "/api/families/{id:guid}/loads", "/api/families/requests/{id:guid}/seen",
         // Свои уведомления: прочесть, настроить
         "/api/notifications/{id:long}/read", "/api/notifications/read-all", "/api/notifications/read-link", "/api/notifications/settings",
         // Следить за расписанием — личная подписка на уведомления
         "/api/schedules/{id:guid}/follow",
         // Аналитика: свои данные из ToadTools — любой роли
         "/api/usage/events", "/api/usage/pageview",
         // Отработка коллизий — любой роли, Наблюдателю тоже (в своих разделах; проверяет CollisionChanges)
         "/api/clash/collisions/bulk", "/api/clash/collisions/{id:guid}/status", "/api/clash/collisions/{id:guid}/assignee",
         "/api/clash/collisions/{id:guid}/notes", "/api/clash/collisions/{id:guid}/take"];

    [Test]
    public async Task Authorization_MutatingEndpoints_RejectViewer()
    {
        var viewer = await ClientAsync(UserRole.Viewer);
        var routes = Server.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .SelectMany(endpoint => (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? [])
                .Select(method => (method, path: "/" + endpoint.RoutePattern.RawText!.Trim('/'))))
            .Where(route => route.method is "POST" or "PUT" or "DELETE" && route.path.StartsWith("/api/") && !Open.Contains(route.path)
                            && !Personal.Contains(route.path))
            .Distinct()
            .ToList();

        routes.ShouldNotBeEmpty();
        var allowed = new List<string>();
        foreach (var (method, path) in routes)
        {
            var url = System.Text.RegularExpressions.Regex.Replace(path, @"\{[^}]+\}", match =>
                match.Value.Contains("slot") || match.Value.Contains(":long") ? "1" : Guid.NewGuid().ToString());
            using var request = new HttpRequestMessage(new HttpMethod(method), url)
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json")
            };

            var response = await viewer.SendAsync(request);
            // Маршруты агентов и движка пускают только по своему ключу: пользователя они не узнают вовсе (401), а не запрещают (403).
            var rejected = response.StatusCode == HttpStatusCode.Forbidden
                           || (External(path) && response.StatusCode == HttpStatusCode.Unauthorized);
            if (!rejected) allowed.Add($"{method} {path} → {(int)response.StatusCode}");
        }

        allowed.ShouldBeEmpty();
    }

    /// <summary>Маршруты со своим ключом: агенты фермы, движок коллизий, агенты Revit Server.</summary>
    private static bool External(string path) =>
        path.StartsWith("/api/agent/") || path.StartsWith("/api/engine/") || path.StartsWith("/api/revit-server-agent/");

    /// <summary>Политики, которых нет у проектировщика: маршрут с любой из них ему закрыт.</summary>
    private static readonly string[] Staff = [Policies.Viewer, Policies.Operator, Policies.Admin];

    /// <summary>
    ///     Проектировщик видит только маршруты участников (<c>MapMemberEndpoints</c>, вход, свои токены, health): у них нет
    ///     политик наблюдателя и старше. Остальное ему 403, агентам и движку — 401. Новые маршруты попадают сюда сами.
    /// </summary>
    [Test]
    public async Task Authorization_DesignerSeesOnlyMemberRoutes()
    {
        var designer = await ClientAsync(UserRole.Designer);
        var routes = Server.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .SelectMany(endpoint => (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? [])
                .Select(method => (method, path: "/" + endpoint.RoutePattern.RawText!.Trim('/'),
                    staff: endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>().Any(data => Staff.Contains(data.Policy)))))
            .Where(route => route.path.StartsWith("/api/") && !Open.Contains(route.path))
            .Distinct()
            .ToList();

        var members = routes.Where(route => !route.staff && !External(route.path))
            .Select(route => $"{route.method} {route.path}").ToList();
        members.ShouldContain("GET /api/clash/collisions/{id:guid}");
        members.ShouldContain("GET /api/clash/collisions/{id:guid}/image");
        members.ShouldContain("GET /api/clash/parts/{id:guid}/approved/collisions");
        members.ShouldContain("GET /api/clash/parts/{id:guid}/versions");
        members.ShouldContain("POST /api/clash/collisions/{id:guid}/status");
        members.ShouldContain("POST /api/clash/collisions/{id:guid}/assignee");
        members.ShouldContain("POST /api/clash/collisions/{id:guid}/notes");
        members.ShouldNotContain("POST /api/clash/collisions/{id:guid}/merge");
        members.ShouldNotContain("GET /api/clash/parts/{id:guid}");
        members.ShouldNotContain("POST /api/loi/checks"); // статистику LOI отправляют только координаторы и администраторы
        members.ShouldContain("GET /api/modules"); // по нему веб проектировщика собирает меню
        // Аналитика LOI: проектировщик только смотрит; настройки, поправки моделей и пересчёт — не ему
        string[] loiAnalytics =
        [
            "GET /api/loi/analytics/settings", "GET /api/loi/analytics/filters", "GET /api/loi/analytics/overview", "GET /api/loi/analytics/models",
            "GET /api/loi/analytics/model", "GET /api/loi/analytics/parameters", "GET /api/loi/analytics/models.csv"
        ];
        members.Where(route => route.Contains(" /api/loi/")).ShouldBe(loiAnalytics, ignoreOrder: true);
        // Семейства: проектировщик ищет, открывает карточку, грузит из панели и ведёт свои заявки; «На проверке», «Нужно решение», параметры,
        // публикация и правка — не ему
        string[] families =
        [
            "GET /api/families/search", "GET /api/families/facets", "GET /api/families/{id:guid}", "GET /api/families/{id:guid}/preview",
            // Панель Revit: библиотека, учёт загрузок, состояние семейств проекта
            "GET /api/families/library", "POST /api/families/{id:guid}/loads", "POST /api/families/project-status",
            // Заявки: проектировщик подаёт, пишет, прикладывает файлы и присоединяется; ведёт заявку координатор
            "GET /api/families/requests", "GET /api/families/requests/updates", "GET /api/families/requests/similar", "GET /api/families/requests/{id:guid}",
            "GET /api/families/requests/{id:guid}/files/{fileId:guid}", "POST /api/families/requests/{id:guid}/seen", "POST /api/families/requests",
            "POST /api/families/requests/{id:guid}/join", "POST /api/families/requests/{id:guid}/leave", "POST /api/families/requests/{id:guid}/messages",
            "POST /api/families/requests/{id:guid}/files",
            // Правка своей заявки, подсказка проектов и направления — форма показывает, кому уйдёт заявка
            "PUT /api/families/requests/{id:guid}", "GET /api/families/requests/projects", "GET /api/families/directions",
            // Приёмка и отзыв своей заявки
            "POST /api/families/requests/{id:guid}/accept", "POST /api/families/requests/{id:guid}/decline", "POST /api/families/requests/{id:guid}/withdraw",
            // Вложения: загрузка до подачи, свой «ничейный» файл, удаление своего
            "POST /api/families/requests/uploads", "GET /api/families/requests/uploads/{fileId:guid}", "DELETE /api/families/requests/{id:guid}/files/{fileId:guid}"
        ];
        members.Where(route => route.Contains(" /api/families")).ShouldBe(families, ignoreOrder: true);
        // Аналитика: проектировщик только отправляет свои данные, ничего не читает
        string[] usage = ["POST /api/usage/events", "POST /api/usage/pageview"];
        members.Where(route => route.Contains(" /api/usage")).ShouldBe(usage, ignoreOrder: true);
        members.Where(route => !route.Contains(" /api/auth/") && !route.EndsWith(" /api/health") && !route.Contains(" /api/clash/")
                               && !route.EndsWith(" /api/modules") && !families.Contains(route) && !loiAnalytics.Contains(route) && !usage.Contains(route)
                               && !route.Contains(" /api/profile") && !route.EndsWith("/card") && !route.Contains(" /api/notifications") && !route.EndsWith(" /api/me/today") && !route.EndsWith(" /api/search"))
            .ShouldBeEmpty();

        var wrong = new List<string>();
        foreach (var (method, path, staff) in routes)
        {
            var url = System.Text.RegularExpressions.Regex.Replace(path, @"\{[^}]+\}", match =>
                match.Value.Contains("slot") || match.Value.Contains(":int") || match.Value.Contains(":long") ? "1" : Guid.NewGuid().ToString());
            using var request = new HttpRequestMessage(new HttpMethod(method), url);
            if (method is "POST" or "PUT" or "DELETE") request.Content = new StringContent("{}", Encoding.UTF8, "application/json");

            var response = await designer.SendAsync(request);
            var external = External(path);
            var rejected = response.StatusCode == HttpStatusCode.Forbidden || (external && response.StatusCode == HttpStatusCode.Unauthorized);
            if (rejected != (staff || external)) wrong.Add($"{method} {path} → {(int)response.StatusCode}");
        }

        wrong.ShouldBeEmpty();
        // Живые обновления рассылают события всех модулей — проектировщику их видеть не положено.
        (await designer.PostAsync("/hubs/ui/negotiate?negotiateVersion=1", null)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
    }
}
