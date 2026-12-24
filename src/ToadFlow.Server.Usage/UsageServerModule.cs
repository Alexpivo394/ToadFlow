using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using ToadFlow.Server.Modules;
using ToadFlow.Server.Usage.Data;
using ToadFlow.Server.Usage.Ingest;
using ToadFlow.Server.Usage.Query;
using ToadFlow.Server.Usage.Service;
using ToadFlow.Server.Usage.Settings;
using ToadFlow.Server.Usage.Maintenance;
using ToadFlow.Server.Usage.RevitServers;

namespace ToadFlow.Server.Usage;

/// <summary>
///     Модуль «Аналитика»: как проектировщики работают в Revit (сессии, ожидания, команды, машины — присылает ToadTools) и в
///     сервисе (посещения веба, вызовы плагинов). Заданий и расписаний у модуля нет.
/// </summary>
public sealed class UsageServerModule : IServerModule
{
    public string Name => "usage";

    public string Title => "Аналитика";

    public string Kind => "";

    public IReadOnlyCollection<string> Kinds => [];

    public bool HasJobs => false;

    public string HistoryPath => "/usage";

    public bool UsesOutputFolder => false;

    public void AddServices(IServiceCollection services)
    {
        services.AddScoped<UsageIngest>();
        services.AddScoped<RsIngest>();
        services.AddAuthentication().AddScheme<AuthenticationSchemeOptions, RsAgentAuth>(RsAgentAuth.SchemeName, null);
        services.AddAuthorization(options => options.AddPolicy(RsAgentAuth.Policy,
            policy => policy.AddAuthenticationSchemes(RsAgentAuth.SchemeName).RequireAuthenticatedUser()));
        services.AddScoped<UsageQuery>();
        services.AddScoped<UsageSettingsStore>();
        services.AddSingleton<UsageCleaner>();
        services.AddHostedService(provider => provider.GetRequiredService<UsageCleaner>());
        services.AddSingleton<ToadFlow.Server.Overview.IOverviewSource, UsageOverview>();
        services.AddSingleton<PluginCallCounter>();
        services.AddHostedService<PluginCallFlusher>();
        // Учёт вызовов плагинов — в начале конвейера сервера; у выключенного модуля фильтра нет вовсе.
        services.AddTransient<IStartupFilter, PluginCallStartupFilter>();
    }

    public void ConfigureModel(ModelBuilder model)
    {
        UsageModel.Configure(model);
        RsModel.Configure(model);
    }

    /// <summary>Агенты Revit Server входят своим ключом, а не ключом агента фермы.</summary>
    public void MapExternalEndpoints(IEndpointRouteBuilder app) => app.MapRevitServerAgent();

    /// <summary>Чтение — от Наблюдателя: проектировщик данные отправляет, но не видит.</summary>
    public void MapEndpoints(RouteGroupBuilder api)
    {
        var usage = api.MapGroup("/usage").WithBadRequests();
        usage.MapUsageFilters();
        usage.MapUsageWaits();
        usage.MapUsageMachines();
        usage.MapUsageCoverage();
        usage.MapUsageCommands();
        usage.MapUsageService();
        usage.MapUsageSummary();
        usage.MapUsagePeople();
        usage.MapUsageSettings();
        usage.MapRevitServers();
        usage.MapRevitServerAdmin();
    }

    /// <summary>Приём пачек от ToadTools и отметки переходов веба — любой роли: проектировщик данные отправляет, но не читает.</summary>
    public void MapMemberEndpoints(RouteGroupBuilder members)
    {
        var usage = members.MapGroup("/usage");
        usage.MapUsageIngest();
        usage.MapUsagePageViews();
    }

    public Task<IReadOnlyList<string>> ValidateSettingsAsync(JsonElement settings, IServiceProvider services, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<string>>(["У модуля «Аналитика» нет расписаний"]);

    public Task<string> BuildPayloadAsync(JobBuildContext context, IServiceProvider services, CancellationToken ct) =>
        throw new NotSupportedException("У модуля «Аналитика» нет расписаний и заданий");
}
