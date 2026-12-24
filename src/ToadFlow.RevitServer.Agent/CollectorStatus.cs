namespace ToadFlow.RevitServer.Agent;

/// <summary>Работает ли сборщик и, если нет, почему — это видно на карточке сервера в вебе.</summary>
/// <param name="Name"><c>log</c>, <c>load</c>, <c>services</c>, <c>models</c>, <c>locks</c>.</param>
/// <param name="Year">Год Revit Server; null — сборщик машины.</param>
public sealed record CollectorStatus(string Name, int? Year, bool Ok, string? Message);
