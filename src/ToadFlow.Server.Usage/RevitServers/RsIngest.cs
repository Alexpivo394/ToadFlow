using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using ToadFlow.Server.Data;
using ToadFlow.Server.Usage.Ingest;

namespace ToadFlow.Server.Usage.RevitServers;

/// <summary>
///     Сохраняет пачку агента Revit Server. Неверная запись пропускается, остальные сохраняются. Повтор пачки ничего не удваивает:
///     у операций свой <c>id</c>, счётчики минуты не складываются, а берутся наибольшими — агент после перезапуска перечитывает
///     конец лога и присылает те же минуты снова.
/// </summary>
public sealed class RsIngest(ToadFlowDb db, TimeProvider time)
{
    /// <summary>Минуты живут столько дней; запись старше не принимается, иначе она испортила бы готовый час.</summary>
    public const int MinuteDays = 30;

    private static readonly string[] Kinds = ["Sync", "Reload", "Download", "Upload", "Stall"];
    private static readonly string[] Outcomes = ["Succeeded", "Abandoned"];

    public async Task<IngestResult> ApplyAsync(Guid serverId, string agentVersion, IReadOnlyList<JsonElement> items, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var commands = new List<NpgsqlBatchCommand>
        {
            Command("UPDATE usage_rs_servers SET last_seen_at = $2, agent_version = $3 WHERE id = $1", serverId, now,
                agentVersion.Length > 50 ? agentVersion[..50] : agentVersion)
        };
        var operations = new List<NpgsqlBatchCommand>();
        var hours = new HashSet<(int Year, DateTimeOffset Hour)>();
        var skipped = 0;
        foreach (var item in items)
        {
            try
            {
                var built = item.ValueKind == JsonValueKind.Object ? Build(new ItemReader(item, now), serverId, now, hours, operations) : [];
                if (built.Count == 0) skipped++;
                else commands.AddRange(built);
            }
            catch (InvalidItemException)
            {
                skipped++;
            }
        }

        commands.AddRange(hours.Select(h => Rollup(serverId, h.Year, h.Hour)));

        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            await using var batch = new NpgsqlBatch(connection);
            foreach (var command in commands) batch.BatchCommands.Add(command);
            await batch.ExecuteNonQueryAsync(ct);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }

        var duplicates = operations.Count(o => o.RecordsAffected == 0);
        return new IngestResult(items.Count - skipped - duplicates, skipped + duplicates);
    }

    private static List<NpgsqlBatchCommand> Build(ItemReader r, Guid serverId, DateTimeOffset now, HashSet<(int, DateTimeOffset)> hours,
        List<NpgsqlBatchCommand> operations)
    {
        switch (r.String("type"))
        {
            case "server": return [Server(r, serverId)];
            case "load":
            {
                var at = Minute(r, now);
                hours.Add((0, Hour(at)));
                return [Load(r, serverId, at)];
            }
            case "calls":
            {
                var at = Minute(r, now);
                var year = Year(r);
                hours.Add((year, Hour(at)));
                return [Calls(r, serverId, year, at)];
            }
            case "operation":
            {
                var operation = Operation(r, serverId);
                operations.Add(operation);
                return [operation];
            }
            case "error": return [Error(r, serverId)];
            case "models": return Models(r, serverId);
            case "modelDay": return [ModelDay(r, serverId)];
            case "locks": return Locks(r, serverId);
            default: return [];
        }
    }

    private static int Year(ItemReader r) => r.Int("year") is { } year and >= 2012 and < 2100 ? year : throw new InvalidItemException();

    /// <summary>Начало минуты; старше срока минут — неверна.</summary>
    private static DateTimeOffset Minute(ItemReader r, DateTimeOffset now)
    {
        var at = r.Time("at");
        if (at < now.AddDays(-(MinuteDays - 1))) throw new InvalidItemException();
        return new DateTimeOffset(at.Ticks - at.Ticks % TimeSpan.TicksPerMinute, TimeSpan.Zero);
    }

    private static DateTimeOffset Hour(DateTimeOffset at) => new(at.Ticks - at.Ticks % TimeSpan.TicksPerHour, TimeSpan.Zero);

    private static NpgsqlBatchCommand Server(ItemReader r, Guid serverId)
    {
        var disks = r.List("disks").Select(d => new { drive = d.Required("drive", 10), totalBytes = d.Amount("totalBytes") ?? 0, freeBytes = d.Amount("freeBytes") ?? 0 });
        var services = r.List("services").Select(s => new { name = s.Required("name", 100), year = s.Int("year"), running = s.Flag("running") });
        var collectors = r.List("collectors").Select(c => new
        {
            name = c.Required("name", 50), year = c.Int("year"), ok = c.Flag("ok"), message = c.Text("message", 500)
        });
        return Command("""
            UPDATE usage_rs_servers SET os = $2, cpu = $3, cores = $4, ram_mb = $5, addresses = $6, years = $7, log_bytes = $8, disks = $9, services = $10,
                                        collectors = $11, info_at = $12
            WHERE id = $1 AND (info_at IS NULL OR info_at <= $12)
            """, serverId, r.Text("os", 200), r.Text("cpu", 200), r.Count("cores"), r.Count("ramMb"), r.Strings("addresses", 64), r.Years("years"),
            r.Amount("logBytes"), Json(disks), Json(services), Json(collectors), r.Time("at"));
    }

    private static NpgsqlBatchCommand Load(ItemReader r, Guid serverId, DateTimeOffset at)
    {
        var disks = r.List("disks").Select(d => new
        {
            drive = d.Required("drive", 10), latencyMs = d.Double("latencyMs"), queue = d.Double("queue"), freeBytes = d.Amount("freeBytes")
        }).ToList();
        var cpu = r.Double("cpu");
        return Command("""
            INSERT INTO usage_rs_minutes (server_id, year, at, cpu, cpu_max, ram_used_mb, w3wp_mb, net_in, net_out, disk_latency_ms, disks)
            VALUES ($1, 0, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT (server_id, year, at) DO UPDATE SET
                cpu = excluded.cpu, cpu_max = excluded.cpu_max, ram_used_mb = excluded.ram_used_mb, w3wp_mb = excluded.w3wp_mb,
                net_in = excluded.net_in, net_out = excluded.net_out, disk_latency_ms = excluded.disk_latency_ms, disks = excluded.disks
            """, serverId, at, cpu, r.Double("cpuMax") ?? cpu, r.Count("ramUsedMb"), r.Count("w3wpMb"), r.Amount("netInBytes"), r.Amount("netOutBytes"),
            disks.Max(d => d.latencyMs), Json(disks));
    }

    private static NpgsqlBatchCommand Calls(ItemReader r, Guid serverId, int year, DateTimeOffset at)
    {
        var kinds = r.Map("kinds").Take(100).ToDictionary(k => k.Name.Length > 100 ? k.Name[..100] : k.Name,
            k => new { n = k.Value.Amount("n") ?? 0, ms = k.Value.Amount("ms") ?? 0, max = k.Value.Amount("max") ?? 0 });
        // Повтор присылает минуту целиком или только её конец: наибольшее верно в обоих случаях.
        return Command("""
            INSERT INTO usage_rs_minutes AS m (server_id, year, at, calls, call_ms, max_call_ms, people, machines, models, downloads, download_ms, lock_busy, kinds)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            ON CONFLICT (server_id, year, at) DO UPDATE SET
                kinds = CASE WHEN excluded.calls >= coalesce(m.calls, 0) THEN excluded.kinds ELSE m.kinds END,
                calls = GREATEST(m.calls, excluded.calls), call_ms = GREATEST(m.call_ms, excluded.call_ms),
                max_call_ms = GREATEST(m.max_call_ms, excluded.max_call_ms), people = GREATEST(m.people, excluded.people),
                machines = GREATEST(m.machines, excluded.machines), models = GREATEST(m.models, excluded.models),
                downloads = GREATEST(m.downloads, excluded.downloads), download_ms = GREATEST(m.download_ms, excluded.download_ms),
                lock_busy = GREATEST(m.lock_busy, excluded.lock_busy)
            """, serverId, year, at, r.Count("calls") ?? 0, r.Amount("callMs") ?? 0, r.Count("maxCallMs") ?? 0, r.Count("people") ?? 0, r.Count("machines") ?? 0,
            r.Count("models") ?? 0, r.Count("downloads") ?? 0, r.Amount("downloadMs") ?? 0, r.Count("lockBusy") ?? 0, Json(kinds));
    }

    /// <summary>Час заново из своих минут: так верны и поздние, и повторные записи.</summary>
    private static NpgsqlBatchCommand Rollup(Guid serverId, int year, DateTimeOffset hour) => Command("""
        INSERT INTO usage_rs_hours (server_id, year, at, cpu, cpu_max, ram_used_mb, w3wp_mb, net_in, net_out, disk_latency_ms, disks,
                                    calls, call_ms, max_call_ms, people, machines, models, downloads, download_ms, lock_busy, kinds)
        SELECT $1, $2, $3, avg(cpu), max(cpu_max), avg(ram_used_mb)::int, max(w3wp_mb), avg(net_in)::bigint, avg(net_out)::bigint, avg(disk_latency_ms),
               (array_agg(disks ORDER BY at DESC) FILTER (WHERE disks IS NOT NULL))[1],
               sum(calls)::int, sum(call_ms)::bigint, max(max_call_ms), max(people), max(machines), max(models), sum(downloads)::int, sum(download_ms)::bigint,
               sum(lock_busy)::int,
               (SELECT jsonb_object_agg(k, jsonb_build_object('n', n, 'ms', ms, 'max', top)) FROM (
                    SELECT e.key AS k, sum((e.value->>'n')::bigint) AS n, sum((e.value->>'ms')::bigint) AS ms, max((e.value->>'max')::bigint) AS top
                    FROM usage_rs_minutes x, jsonb_each(x.kinds) e
                    WHERE x.server_id = $1 AND x.year = $2 AND x.at >= $3 AND x.at < $4 GROUP BY e.key) byKind)
        FROM usage_rs_minutes WHERE server_id = $1 AND year = $2 AND at >= $3 AND at < $4
        HAVING count(*) > 0
        ON CONFLICT (server_id, year, at) DO UPDATE SET
            cpu = excluded.cpu, cpu_max = excluded.cpu_max, ram_used_mb = excluded.ram_used_mb, w3wp_mb = excluded.w3wp_mb, net_in = excluded.net_in,
            net_out = excluded.net_out, disk_latency_ms = excluded.disk_latency_ms, disks = excluded.disks, calls = excluded.calls, call_ms = excluded.call_ms,
            max_call_ms = excluded.max_call_ms, people = excluded.people, machines = excluded.machines, models = excluded.models,
            downloads = excluded.downloads, download_ms = excluded.download_ms, lock_busy = excluded.lock_busy, kinds = excluded.kinds
        """, serverId, year, hour, hour.AddHours(1));

    private static NpgsqlBatchCommand Operation(ItemReader r, Guid serverId)
    {
        var started = r.Time("startedAt");
        var ended = r.Time("endedAt");
        if (ended < started) throw new InvalidItemException();
        var machine = r.Required("machine", 100);
        return Command("""
            INSERT INTO usage_rs_operations (id, server_id, year, kind, started_at, ended_at, server_ms, calls, user_name, machine_key, machine_name, model_guid,
                                             outcome, redos, redo_ms, redo_user_name, redo_machine_key, method)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
            ON CONFLICT (id) DO NOTHING
            """, r.Guid("id"), serverId, Year(r), r.OneOf("kind", Kinds) ?? throw new InvalidItemException(), started, ended, r.Amount("serverMs") ?? 0,
            r.Count("calls") ?? 0, r.Text("user", 200), UsageValues.MachineKey(machine), machine, r.Guid("modelGuid"),
            r.OneOf("outcome", Outcomes) ?? throw new InvalidItemException(), r.Count("redos") ?? 0, r.Amount("redoMs") ?? 0, r.Text("redoUser", 200),
            r.Text("redoMachine", 100) is { } redo ? UsageValues.MachineKey(redo) : null, r.Text("method", 100));
    }

    private static NpgsqlBatchCommand Error(ItemReader r, Guid serverId)
    {
        var at = r.Time("at");
        return Command("""
            INSERT INTO usage_rs_errors AS e (server_id, year, source, kind, at, text, count) VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (server_id, year, source, kind, at) DO UPDATE SET count = GREATEST(e.count, excluded.count), text = coalesce(excluded.text, e.text)
            """, serverId, Year(r), r.Required("source", 50), r.Required("kind", 100),
            new DateTimeOffset(at.Ticks - at.Ticks % TimeSpan.TicksPerMinute, TimeSpan.Zero), r.Text("text", 500), r.Count("count") ?? 1);
    }

    private static List<NpgsqlBatchCommand> Models(ItemReader r, Guid serverId)
    {
        var at = r.Time("at");
        var year = Year(r);
        var commands = new List<NpgsqlBatchCommand>();
        var guids = new List<Guid>();
        foreach (var model in r.List("models"))
        {
            var guid = model.Guid("guid");
            var path = model.Required("path", 1000).Replace('\\', '/').Trim('/');
            guids.Add(guid);
            commands.Add(Command("""
                INSERT INTO usage_rs_models (server_id, year, guid, path, path_key, size_bytes, modified_at, seen_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (server_id, year, guid) DO UPDATE SET
                    path = excluded.path, path_key = excluded.path_key, size_bytes = excluded.size_bytes, modified_at = excluded.modified_at,
                    seen_at = excluded.seen_at, deleted_at = NULL
                """, serverId, year, guid, path, UsageValues.ModelKey(path), model.Amount("sizeBytes") ?? 0, model.OptionalTime("modifiedAt"), at));
        }

        // Удалённой модель считается только по полному обходу: сбой обхода не должен «удалить» всё, до чего он не дошёл.
        if (r.Flag("complete"))
            commands.Add(Command("UPDATE usage_rs_models SET deleted_at = $3 WHERE server_id = $1 AND year = $2 AND deleted_at IS NULL AND guid <> ALL($4)",
                serverId, year, at, guids.ToArray()));
        return commands;
    }

    private static NpgsqlBatchCommand ModelDay(ItemReader r, Guid serverId) => Command("""
        INSERT INTO usage_rs_model_days (server_id, year, guid, day, versions, size_bytes, authors) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (server_id, year, guid, day) DO UPDATE SET versions = excluded.versions, size_bytes = excluded.size_bytes, authors = excluded.authors
        """, serverId, Year(r), r.Guid("guid"), r.Day("day"), r.Count("versions") ?? 0, r.Amount("sizeBytes") ?? 0, r.Strings("authors", 200));

    /// <summary>Снимок года заменяет прежний целиком; у блокировок админки остаётся время, когда их увидели впервые.</summary>
    private static List<NpgsqlBatchCommand> Locks(ItemReader r, Guid serverId)
    {
        var at = r.Time("at");
        var year = Year(r);
        var commands = new List<NpgsqlBatchCommand> { Command("DELETE FROM usage_rs_locks WHERE server_id = $1 AND year = $2", serverId, year) };
        commands.AddRange(r.List("locks").Select(l => Command("""
            INSERT INTO usage_rs_locks (server_id, year, path, guid, user_name, since, seen_at, options, lock_type) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (server_id, year, path) DO UPDATE SET since = LEAST(usage_rs_locks.since, excluded.since)
            """, serverId, year, l.Required("path", 1000).Replace('\\', '/').Trim('/'), l.OptionalGuid("guid"), l.Text("user", 200), l.Time("since"), at,
            l.Count("options"), l.Count("lockType"))));
        if (!r.Has("adminLocks")) return commands; // агент до 3.9.3 или Revit Server не ответил

        var paths = r.Strings("adminLocks", 1000).Select(p => p.Replace('\\', '/').Trim('/')).Where(p => p.Length > 0).Distinct().ToArray();
        commands.Add(Command("DELETE FROM usage_rs_admin_locks WHERE server_id = $1 AND year = $2 AND NOT path = ANY($3)", serverId, year, paths));
        commands.Add(Command("""
            INSERT INTO usage_rs_admin_locks (server_id, year, path, since, seen_at) SELECT $1, $2, p, $4, $4 FROM unnest($3) p
            ON CONFLICT (server_id, year, path) DO UPDATE SET seen_at = excluded.seen_at
            """, serverId, year, paths, at));
        return commands;
    }

    private sealed record JsonValue(string Text);

    private static JsonValue Json(object value) => new(JsonSerializer.Serialize(value, ToadFlowDb.Json));

    private static NpgsqlBatchCommand Command(string sql, params object?[] values)
    {
        var command = new NpgsqlBatchCommand(sql);
        foreach (var value in values)
            command.Parameters.Add(value is JsonValue json
                ? new NpgsqlParameter { Value = json.Text, NpgsqlDbType = NpgsqlDbType.Jsonb }
                : new NpgsqlParameter { Value = value ?? DBNull.Value });
        return command;
    }
}
