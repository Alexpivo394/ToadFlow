using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ToadFlow.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class RevitServerTables : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "usage_rs_codes",
                columns: table => new
                {
                    code = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: false),
                    created_by_user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    used_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    used_by_server_id = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_codes", x => x.code);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_servers",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    name = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    name_key = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    key_hash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    is_disabled = table.Column<bool>(type: "boolean", nullable: false),
                    registered_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    last_seen_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    agent_version = table.Column<string>(type: "text", nullable: false),
                    os = table.Column<string>(type: "text", nullable: true),
                    cpu = table.Column<string>(type: "text", nullable: true),
                    cores = table.Column<int>(type: "integer", nullable: true),
                    ram_mb = table.Column<int>(type: "integer", nullable: true),
                    addresses = table.Column<string[]>(type: "text[]", nullable: false),
                    years = table.Column<int[]>(type: "integer[]", nullable: false),
                    log_bytes = table.Column<long>(type: "bigint", nullable: true),
                    disks = table.Column<string>(type: "jsonb", nullable: false),
                    services = table.Column<string>(type: "jsonb", nullable: false),
                    collectors = table.Column<string>(type: "jsonb", nullable: false),
                    info_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_servers", x => x.id);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_errors",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    source = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    kind = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    text = table.Column<string>(type: "text", nullable: true),
                    count = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_errors", x => new { x.server_id, x.year, x.source, x.kind, x.at });
                    table.ForeignKey(
                        name: "fk_usage_rs_errors_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_hours",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    cpu = table.Column<double>(type: "double precision", nullable: true),
                    cpu_max = table.Column<double>(type: "double precision", nullable: true),
                    ram_used_mb = table.Column<int>(type: "integer", nullable: true),
                    w3wp_mb = table.Column<int>(type: "integer", nullable: true),
                    net_in = table.Column<long>(type: "bigint", nullable: true),
                    net_out = table.Column<long>(type: "bigint", nullable: true),
                    disk_latency_ms = table.Column<double>(type: "double precision", nullable: true),
                    disks = table.Column<string>(type: "jsonb", nullable: true),
                    calls = table.Column<int>(type: "integer", nullable: true),
                    call_ms = table.Column<long>(type: "bigint", nullable: true),
                    max_call_ms = table.Column<int>(type: "integer", nullable: true),
                    people = table.Column<int>(type: "integer", nullable: true),
                    machines = table.Column<int>(type: "integer", nullable: true),
                    models = table.Column<int>(type: "integer", nullable: true),
                    downloads = table.Column<int>(type: "integer", nullable: true),
                    download_ms = table.Column<long>(type: "bigint", nullable: true),
                    lock_busy = table.Column<int>(type: "integer", nullable: true),
                    kinds = table.Column<string>(type: "jsonb", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_hours", x => new { x.server_id, x.year, x.at });
                    table.ForeignKey(
                        name: "fk_usage_rs_hours_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_locks",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    path = table.Column<string>(type: "text", nullable: false),
                    guid = table.Column<Guid>(type: "uuid", nullable: true),
                    user_name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    since = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    seen_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_locks", x => new { x.server_id, x.year, x.path });
                    table.ForeignKey(
                        name: "fk_usage_rs_locks_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_minutes",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    cpu = table.Column<double>(type: "double precision", nullable: true),
                    cpu_max = table.Column<double>(type: "double precision", nullable: true),
                    ram_used_mb = table.Column<int>(type: "integer", nullable: true),
                    w3wp_mb = table.Column<int>(type: "integer", nullable: true),
                    net_in = table.Column<long>(type: "bigint", nullable: true),
                    net_out = table.Column<long>(type: "bigint", nullable: true),
                    disk_latency_ms = table.Column<double>(type: "double precision", nullable: true),
                    disks = table.Column<string>(type: "jsonb", nullable: true),
                    calls = table.Column<int>(type: "integer", nullable: true),
                    call_ms = table.Column<long>(type: "bigint", nullable: true),
                    max_call_ms = table.Column<int>(type: "integer", nullable: true),
                    people = table.Column<int>(type: "integer", nullable: true),
                    machines = table.Column<int>(type: "integer", nullable: true),
                    models = table.Column<int>(type: "integer", nullable: true),
                    downloads = table.Column<int>(type: "integer", nullable: true),
                    download_ms = table.Column<long>(type: "bigint", nullable: true),
                    lock_busy = table.Column<int>(type: "integer", nullable: true),
                    kinds = table.Column<string>(type: "jsonb", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_minutes", x => new { x.server_id, x.year, x.at });
                    table.ForeignKey(
                        name: "fk_usage_rs_minutes_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_model_days",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    guid = table.Column<Guid>(type: "uuid", nullable: false),
                    day = table.Column<DateOnly>(type: "date", nullable: false),
                    versions = table.Column<int>(type: "integer", nullable: false),
                    size_bytes = table.Column<long>(type: "bigint", nullable: false),
                    authors = table.Column<string[]>(type: "text[]", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_model_days", x => new { x.server_id, x.year, x.guid, x.day });
                    table.ForeignKey(
                        name: "fk_usage_rs_model_days_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_models",
                columns: table => new
                {
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    guid = table.Column<Guid>(type: "uuid", nullable: false),
                    path = table.Column<string>(type: "text", nullable: false),
                    path_key = table.Column<string>(type: "text", nullable: false),
                    size_bytes = table.Column<long>(type: "bigint", nullable: false),
                    modified_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    seen_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_models", x => new { x.server_id, x.year, x.guid });
                    table.ForeignKey(
                        name: "fk_usage_rs_models_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "usage_rs_operations",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    server_id = table.Column<Guid>(type: "uuid", nullable: false),
                    year = table.Column<int>(type: "integer", nullable: false),
                    kind = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    started_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ended_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    server_ms = table.Column<long>(type: "bigint", nullable: false),
                    calls = table.Column<int>(type: "integer", nullable: false),
                    user_name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    machine_key = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    machine_name = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    model_guid = table.Column<Guid>(type: "uuid", nullable: false),
                    outcome = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    redos = table.Column<int>(type: "integer", nullable: false),
                    redo_ms = table.Column<long>(type: "bigint", nullable: false),
                    redo_user_name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    redo_machine_key = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: true),
                    method = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_usage_rs_operations", x => x.id);
                    table.ForeignKey(
                        name: "fk_usage_rs_operations_usage_rs_servers_server_id",
                        column: x => x.server_id,
                        principalTable: "usage_rs_servers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_errors_server_id_at",
                table: "usage_rs_errors",
                columns: new[] { "server_id", "at" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_hours_at",
                table: "usage_rs_hours",
                column: "at");

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_minutes_at",
                table: "usage_rs_minutes",
                column: "at");

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_model_days_server_id_day",
                table: "usage_rs_model_days",
                columns: new[] { "server_id", "day" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_models_server_id_path_key",
                table: "usage_rs_models",
                columns: new[] { "server_id", "path_key" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_operations_machine_key_started_at",
                table: "usage_rs_operations",
                columns: new[] { "machine_key", "started_at" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_operations_server_id_model_guid_started_at",
                table: "usage_rs_operations",
                columns: new[] { "server_id", "model_guid", "started_at" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_operations_server_id_started_at",
                table: "usage_rs_operations",
                columns: new[] { "server_id", "started_at" });

            migrationBuilder.CreateIndex(
                name: "ix_usage_rs_servers_name_key",
                table: "usage_rs_servers",
                column: "name_key",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "usage_rs_codes");

            migrationBuilder.DropTable(
                name: "usage_rs_errors");

            migrationBuilder.DropTable(
                name: "usage_rs_hours");

            migrationBuilder.DropTable(
                name: "usage_rs_locks");

            migrationBuilder.DropTable(
                name: "usage_rs_minutes");

            migrationBuilder.DropTable(
                name: "usage_rs_model_days");

            migrationBuilder.DropTable(
                name: "usage_rs_models");

            migrationBuilder.DropTable(
                name: "usage_rs_operations");

            migrationBuilder.DropTable(
                name: "usage_rs_servers");
        }
    }
}
