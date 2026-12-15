# Сервер ToadFlow (ядро + модули). Контекст сборки — корень репозитория.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY global.json Directory.Build.props Directory.Packages.props NuGet.Config ./
COPY src/ToadFlow.Contracts/ToadFlow.Contracts.csproj src/ToadFlow.Contracts/
COPY src/ToadFlow.Server/ToadFlow.Server.csproj src/ToadFlow.Server/
COPY src/ToadFlow.Server.Export/ToadFlow.Server.Export.csproj src/ToadFlow.Server.Export/
COPY src/ToadFlow.Server.Loi/ToadFlow.Server.Loi.csproj src/ToadFlow.Server.Loi/
COPY src/ToadFlow.Server.Clash/ToadFlow.Server.Clash.csproj src/ToadFlow.Server.Clash/
COPY src/ToadFlow.Server.Families/ToadFlow.Server.Families.csproj src/ToadFlow.Server.Families/
COPY src/ToadFlow.Server.Usage/ToadFlow.Server.Usage.csproj src/ToadFlow.Server.Usage/
COPY src/ToadFlow.Server.Host/ToadFlow.Server.Host.csproj src/ToadFlow.Server.Host/
RUN dotnet restore src/ToadFlow.Server.Host/ToadFlow.Server.Host.csproj

COPY src/ src/
# Версия — из первой строки Changelog.md («# 3.7.2 — 2026-12-15»): без неё сборка ставит 1.0.0, и «Обзор» показывает не ту версию.
# Выпуск ещё готовится — версия с суффиксом -dev.
COPY Changelog.md ./
RUN VERSION=$(head -n 1 Changelog.md | sed -E 's/^# ([0-9]+\.[0-9]+\.[0-9]+).*/\1/') \
    && case "$VERSION" in [0-9]*.[0-9]*.[0-9]*) ;; *) echo "Нет версии в первой строке Changelog.md" >&2; exit 1 ;; esac \
    && if head -n 1 Changelog.md | grep -q "готовится"; then VERSION="$VERSION-dev"; fi \
    && dotnet publish src/ToadFlow.Server.Host/ToadFlow.Server.Host.csproj -c Release -o /app --no-restore -p:Version=$VERSION

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /app .
ENV ASPNETCORE_URLS=http://+:8080 \
    ASPNETCORE_ENVIRONMENT=Production
EXPOSE 8080
# Хранилища коллизий и семейств (тома clash и families в docker compose): создаются заранее, чтобы тома унаследовали владельца app.
RUN mkdir -p /data/clash /data/families && chown app /data/clash /data/families
USER app
ENTRYPOINT ["dotnet", "ToadFlow.Server.Host.dll"]
