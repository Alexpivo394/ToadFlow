using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Agents;
using ToadFlow.Server.Auth;
using ToadFlow.Server.Overview;
using ToadFlow.Server.Search;
using ToadFlow.Server.Data;
using ToadFlow.Server.Maintenance;
using ToadFlow.Server.Events;
using ToadFlow.Server.Health;
using ToadFlow.Server.Modules;
using ToadFlow.Server.Naming;
using ToadFlow.Server.Queue;
using ToadFlow.Server.Runs;
using ToadFlow.Server.Schedules;
using ToadFlow.Server.Settings;
using ToadFlow.Server.Sources;
using ToadFlow.Server.Users;
using ToadFlow.Server.Notifications;
#if DEBUG
using ToadFlow.Server.Dev;
#endif

namespace ToadFlow.Server;

/// <summary>Сборка сервера: каждая часть ядра и модули регистрируются здесь.</summary>
public static class ServerSetup
{
    public static WebApplicationBuilder AddToadFlowServer(this WebApplicationBuilder builder)
    {
#if DEBUG
        EmbeddedPostgres.UseIfConfigured(builder);
#endif
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddDbContext<ToadFlowDb>(options => options
            .UseNpgsql(builder.Configuration.GetConnectionString("Postgres"))
            .UseSnakeCaseNamingConvention());
        builder.Services.AddHostedService<MigrationRunner>(); // первым: остальные службы стартуют после миграций
        builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
        builder.AddToadFlowAuth();
        builder.Services.AddDomainEvents();
        builder.Services.AddNotifications();
        builder.Services.AddGlobalSearch();
        builder.Services.AddScoped<ISettingsStore, SettingsStore>();
        builder.Services.AddScoped<NamingStore>();
        builder.Services.AddAgents();
        builder.Services.AddQueue();
        builder.Services.AddSingleton<ModuleSet>();
        builder.Services.AddSingleton<ServerModuleRegistry>();
        builder.Services.AddHostedService<DisabledModuleJobs>();
        builder.Services.AddSchedules();
        builder.Services.AddSingleton<ServerStart>();
        builder.Services.AddScoped<ServerStatsReader>();
        builder.Services.AddSingleton<IServerLoadSource>(_ => LinuxLoadSource.OfMachine());
        builder.Services.AddSingleton<ServerLoadHistory>();
        builder.Services.AddHostedService<ServerLoadSampler>();
        builder.Services.AddScoped<CoreAttention>();
        builder.Services.AddScoped<AttentionResolutions>();
        builder.Services.AddScoped<OverviewPulseReader>();
        builder.Services.AddSingleton<OverviewCache>();
        builder.Services.AddSingleton<IDataVolume>(new PathVolume("Сервер", () => AppContext.BaseDirectory));
        builder.Services.AddHostedService<RetentionCleaner>();
        builder.Services.AddRequestDecompression(); // агенты сжимают части загрузок (Content-Encoding: gzip)
        return builder;
    }

    public static void UseToadFlowServer(this WebApplication app)
    {
        _ = app.Services.GetRequiredService<ModuleSet>(); // неизвестное имя в MODULES — ошибка при старте, а не при первом запросе
        _ = app.Services.GetRequiredService<ServerStart>();
        app.UseForwardedHeaders(); // адрес клиента за nginx — для лимитов входа и регистрации
        app.UseRequestDecompression();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseRateLimiter();

        // Участники — любая роль, в том числе проектировщик; всё остальное ядра и модулей — от наблюдателя и старше.
        var members = app.MapGroup("/api").RequireAuthorization(Policies.Member);
        members.MapHealth();
        members.MapAuth();
        members.MapApiTokens();
        members.MapRegistration();
        members.MapProfile();
        members.MapNotifications();
        members.MapPersonal();
        members.MapGlobalSearch();
        members.MapModuleList();
        members.MapModuleMemberEndpoints(app.Services);

        var api = members.MapGroup("").RequireAuthorization(Policies.Viewer);
        // Ферма и администрирование — с координатора; Наблюдателю из них остаются только то, что нужно «Обзору», LOI и коллизиям:
        // список агентов, источники, общие настройки, расписания и история своих модулей.
        var staff = api.MapGroup("").RequireAuthorization(Policies.Operator);
        api.MapUsers();
        staff.MapEvents();
        api.MapSettings();
        staff.MapNaming();
        api.MapSources();
        api.MapAgents();
        api.MapSchedules();
        api.MapRunCommands();
        api.MapHistory();
        api.MapOverview();
        staff.MapFarmSummary();
        staff.MapServerStats();
        api.MapInstances();
        api.MapModules(app.Services);

        var agentApi = app.MapGroup("/api/agent").RequireAuthorization(Policies.Agent);
        agentApi.MapModuleAgentEndpoints(app.Services);
        app.MapModuleExternalEndpoints(app.Services);

        // Хаб рассылает события всех модулей: проектировщику их видеть не положено.
        app.MapHub<UiHub>("/hubs/ui").RequireAuthorization(Policies.Viewer);
        app.MapHub<MeHub>("/hubs/me").RequireAuthorization(Policies.Member);
        app.MapHub<AgentHub>("/hubs/agent");
    }
}
